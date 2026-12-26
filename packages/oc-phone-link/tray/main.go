package main

import (
	"fmt"
	"io"
	"os"
)

func parseArgs(args []string) (check bool, err error) {
	for _, arg := range args {
		switch arg {
		case "--check", "-check":
			check = true
		default:
			return false, fmt.Errorf("unknown argument: %s", arg)
		}
	}
	return check, nil
}

func run(args []string, stdout, stderr io.Writer, getenv func(string) string, getwd func() (string, error)) int {
	check, err := parseArgs(args)
	if err != nil {
		writeCheckError(stderr, err)
		return 2
	}
	port := ResolveLoopbackPort(getenv)
	dataDir := ResolveDataDir(getenv, getwd)
	statePath := StatePath(dataDir)
	if check {
		client := NewClient(LoopbackBaseURL(port))
		return runCheck(statePath, client, stdout, stderr)
	}
	return runTray(port, dataDir)
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdout, os.Stderr, os.Getenv, os.Getwd))
}
