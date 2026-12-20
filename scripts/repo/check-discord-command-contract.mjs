#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  checkCommandContract,
  formatCommandContractProblems,
} from "./discord-command-contract.mjs";
import {
  checkCommandDtoContract,
  formatCommandDtoContractProblems,
} from "./discord-command-dto-contract.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const definitionsPath = path.join(
  repoRoot,
  "packages/bot/src/slashCommands.ts"
);
const adapterPath = path.join(repoRoot, "packages/bot/src/adapters/discord.ts");
const dtoPath = path.join(
  repoRoot,
  "packages/bot/src/discord/dto/commandOptions.dto.ts"
);

const definitionsSource = fs.readFileSync(definitionsPath, "utf8");

const problems = checkCommandContract(
  definitionsSource,
  fs.readFileSync(adapterPath, "utf8")
);
const dtoProblems = checkCommandDtoContract(
  definitionsSource,
  fs.readFileSync(dtoPath, "utf8")
);

const report = formatCommandContractProblems(problems);
const dtoReport = formatCommandDtoContractProblems(dtoProblems);

let failed = false;

if (report) {
  console.error(`Discord slash command contract check failed:\n${report}`);
  failed = true;
} else {
  console.log(
    "Discord slash command definitions match adapter handlers and options."
  );
}

if (dtoReport) {
  console.error(
    `Discord slash command <-> DTO contract check failed:\n${dtoReport}`
  );
  failed = true;
} else {
  console.log(
    "Discord slash command option types match what the DTO layer supports."
  );
}

if (failed) process.exitCode = 1;
