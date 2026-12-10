#!/usr/bin/env node
import { main } from "./src/cli.mjs";

await main(["login", ...process.argv.slice(2)]);
