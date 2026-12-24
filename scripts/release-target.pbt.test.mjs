import assert from "node:assert/strict"

import { gen, property } from "@anomaly/tear/pbt"
import { propTest } from "@anomaly/tear/pbt/node"

import { ALLOWED, parseTag } from "./release-target.mjs"

const version = gen
  .tuple(gen.int({ min: 0, max: 20 }), gen.int({ min: 0, max: 20 }), gen.int({ min: 0, max: 20 }))
  .map(([major, minor, patch]) => `${major}.${minor}.${patch}`)

const tagParts = gen.tuple(gen.constantFrom(...ALLOWED), version)

propTest(
  "parseTag: name@version round-trips for every allowed package",
  property(tagParts, ([name, ver]) => {
    assert.deepEqual(parseTag(`${name}@${ver}`), { name, version: ver })
  }),
)
