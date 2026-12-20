import { spawn } from "node:child_process"
import { constants } from "node:os"

export interface ShellResult {
  stdout: string
  stderr: string
  exitCode: number
  signal?: string
}

export interface Shell {
  (strings: TemplateStringsArray, ...values: unknown[]): ShellPromise
}

export interface ShellPromise extends PromiseLike<ShellResult> {
  quiet(): ShellPromise
  nothrow(): ShellPromise
  cwd(dir: string): ShellPromise
  env(vars: Record<string, string | undefined>): ShellPromise
  text(): Promise<string>
  json<T = unknown>(): Promise<T>
}

function fail(message: string): never {
  throw new Error(`[oc-bifrost] ${message}`)
}

const SHELL_SYNTAX = /[|&;<>(){}[\]*?^`]/

const WORD_START_SYNTAX = /[~#]/

const EXPANSION = /^\$\{[A-Za-z_][A-Za-z0-9_]*\}|^\$\(|^\$[A-Za-z_0-9][A-Za-z0-9_]*|^%[A-Za-z_][^%]*%/

class ArgvBuilder {
  private readonly words: string[] = []
  private word = ""
  private started = false
  private quote: '"' | "'" | undefined
  private quoteOrigin = ""

  literal(segment: string): void {
    for (let i = 0; i < segment.length; i += 1) {
      const char = segment[i] as string
      if (this.quote !== undefined) {
        if (char === this.quote) this.quote = undefined
        else this.word += char
        this.started = true
        continue
      }
      if (char === '"' || char === "'") {
        this.quote = char
        this.quoteOrigin = segment
        this.started = true
        continue
      }
      if (char === " " || char === "\t") {
        if (this.started) {
          this.words.push(this.word)
          this.word = ""
          this.started = false
        }
        continue
      }
      if (char === "$" || char === "%") {
        const expansion = segment.slice(i).match(EXPANSION)
        if (expansion !== null) {
          fail(
            `refusing to run ${JSON.stringify(segment)}: the command text carries the shell expansion ` +
            `${JSON.stringify(expansion[0])}, which no shell performs here; pass the value as an interpolation instead`,
          )
        }
      }
      if (char === "\n" || char === "\r" || SHELL_SYNTAX.test(char)) {
        fail(
          `refusing to run ${JSON.stringify(segment)}: the command text carries ${JSON.stringify(char)}, ` +
          `which only a shell could interpret and the shell facade runs no shell; ` +
          `pass the value as an interpolation instead`,
        )
      }
      if (!this.started && WORD_START_SYNTAX.test(char)) {
        fail(
          `refusing to run ${JSON.stringify(segment)}: the command text starts a word with ${JSON.stringify(char)}, ` +
          `which only a shell could interpret and the shell facade runs no shell; ` +
          `pass the value as an interpolation instead`,
        )
      }
      this.word += char
      this.started = true
    }
  }

  value(raw: unknown): void {
    this.word += typeof raw === "string" ? raw : String(raw)
    this.started = true
  }

  finish(): string[] {
    if (this.quote !== undefined) {
      fail(
        `refusing to run ${JSON.stringify(this.quoteOrigin)}: the command text ends inside an ` +
        `unterminated ${this.quote} quote`,
      )
    }
    if (this.started) this.words.push(this.word)
    if (this.words.length === 0) fail("refusing to run an empty command")
    return this.words
  }
}

function compose(strings: readonly string[], values: readonly unknown[]): string[] {
  const argv = new ArgvBuilder()
  for (let i = 0; i < strings.length; i += 1) {
    argv.literal(strings[i] ?? "")
    if (i < values.length) argv.value(values[i])
  }
  return argv.finish()
}

function makeShellPromise(
  argv: readonly string[],
  state: { quiet: boolean; nothrow: boolean; cwd?: string; env?: Record<string, string | undefined> },
): ShellPromise {
  const command = argv.join(" ")
  const current = { ...state }
  const execute = (): Promise<ShellResult> =>
    new Promise((resolve, reject) => {
      const child = spawn(argv[0] as string, argv.slice(1), {
        cwd: current.cwd,
        env: { ...process.env, ...current.env },
        windowsHide: true,
      })

      let stdout = ""
      let stderr = ""
      child.stdout?.on("data", (chunk) => {
        stdout += String(chunk)
        if (!current.quiet) process.stdout.write(String(chunk))
      })
      child.stderr?.on("data", (chunk) => {
        stderr += String(chunk)
        if (!current.quiet) process.stderr.write(String(chunk))
      })
      child.on("error", (error) => {
        if ((error as NodeJS.ErrnoException).code === "EINVAL" && process.platform === "win32") {
          reject(
            new Error(
              `[oc-bifrost] cannot run ${JSON.stringify(argv[0])}: on Windows a \`.cmd\`/\`.bat\` launcher ` +
              `(npm, npx, yarn) needs a shell, and the shell facade runs none. Run the program's own JS entry instead.`,
            ),
          )
          return
        }
        reject(error)
      })
      child.on("close", (code, signal) => {
        if (signal !== null) {
          const signum = constants.signals[signal]
          const exitCode = typeof signum === "number" ? 128 + signum : 1
          if (!current.nothrow) {
            reject(new Error(`Command failed (signal ${signal}): ${command}\n${stderr}`))
            return
          }
          resolve({ stdout, stderr, exitCode, signal })
          return
        }
        const exitCode = code ?? 1
        if (exitCode !== 0 && !current.nothrow) {
          reject(new Error(`Command failed (exit ${exitCode}): ${command}\n${stderr}`))
          return
        }
        resolve({ stdout, stderr, exitCode })
      })
    })

  const result = Promise.resolve().then(execute)
  const shell = result as unknown as ShellPromise
  shell.quiet = () => { current.quiet = true; return shell }
  shell.nothrow = () => { current.nothrow = true; return shell }
  shell.cwd = (dir: string) => { current.cwd = dir; return shell }
  shell.env = (vars) => { current.env = { ...current.env, ...vars }; return shell }
  shell.text = () => result.then((r) => r.stdout.trim())
  shell.json = <T,>() => result.then((r) => JSON.parse(r.stdout) as T)
  return shell
}

export function hostShell(): Shell | undefined {
  const bun = (globalThis as { Bun?: { $?: unknown } }).Bun
  return bun && typeof bun.$ === "function" ? (bun.$ as Shell) : undefined
}

export function createShell(): Shell {
  return ((strings: TemplateStringsArray, ...values: unknown[]) =>
    makeShellPromise(compose(Array.from(strings), values), {
      quiet: false,
      nothrow: false,
    })) as Shell
}
