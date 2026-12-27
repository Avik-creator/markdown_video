#!/usr/bin/env node
import { copyFileSync } from "node:fs"

const args = process.argv.slice(2)
copyFileSync(args[args.indexOf("-i") + 1], args.at(-1))
