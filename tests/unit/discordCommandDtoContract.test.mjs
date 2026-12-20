import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkCommandDtoContract,
  extractCommandOptionBuilderCalls,
  extractSupportedOptionTypes,
  formatCommandDtoContractProblems,
} from "../../scripts/repo/discord-command-dto-contract.mjs";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);

function readFixture(relativePath) {
  return fs.readFileSync(path.join(repoRoot, relativePath), "utf8");
}

test("every registered slash command option type matches the DTO layer's SupportedOptionType", () => {
  const definitions = readFixture("packages/bot/src/slashCommands.ts");
  const dto = readFixture(
    "packages/bot/src/discord/dto/commandOptions.dto.ts"
  );

  assert.deepEqual(checkCommandDtoContract(definitions, dto), []);
});

test("extractSupportedOptionTypes parses the literal union from the DTO source", () => {
  const types = extractSupportedOptionTypes(`
    export type SupportedOptionType =
      | 'string'
      | 'integer'
      | 'boolean';
  `);

  assert.deepEqual(types, ["string", "integer", "boolean"]);
});

test("extractCommandOptionBuilderCalls reads command name and option builder calls", () => {
  const source = `
    const slashCommandDefinitions = [
      new SlashCommandBuilder()
        .setName('ping')
        .addStringOption((opt) => opt.setName('target').setRequired(true))
        .addBooleanOption((opt) => opt.setName('verbose')),
    ];
  `;

  const commands = extractCommandOptionBuilderCalls(source);

  assert.equal(commands.length, 1);
  assert.equal(commands[0].name, "ping");
  assert.deepEqual(commands[0].optionBuilderCalls, [
    { methodName: "addStringOption", optionName: "target" },
    { methodName: "addBooleanOption", optionName: "verbose" },
  ]);
});

test("reports a problem when an option builder isn't recognized", () => {
  const definitions = `
    const slashCommandDefinitions = [
      new SlashCommandBuilder()
        .setName('ping')
        .addFutureFancyOption((opt) => opt.setName('target')),
    ];
  `;
  const dto = `
    export type SupportedOptionType =
      | 'string'
      | 'integer';
  `;

  const problems = checkCommandDtoContract(definitions, dto);

  assert.equal(problems.length, 1);
  assert.match(problems[0], /unrecognized option builder 'addFutureFancyOption'/);
});

test("reports a problem when a recognized builder's type isn't in SupportedOptionType", () => {
  const definitions = `
    const slashCommandDefinitions = [
      new SlashCommandBuilder()
        .setName('ping')
        .addBooleanOption((opt) => opt.setName('verbose')),
    ];
  `;
  const dto = `
    export type SupportedOptionType =
      | 'string'
      | 'integer';
  `;

  const problems = checkCommandDtoContract(definitions, dto);

  assert.equal(problems.length, 1);
  assert.match(problems[0], /maps to DTO type 'boolean', which is not in SupportedOptionType/);
});

test("formatCommandDtoContractProblems renders a focused, bulleted diff", () => {
  const report = formatCommandDtoContractProblems(["first issue", "second issue"]);
  assert.equal(report, "  - first issue\n  - second issue");
});

test("formatCommandDtoContractProblems returns an empty string for no problems", () => {
  assert.equal(formatCommandDtoContractProblems([]), "");
});
