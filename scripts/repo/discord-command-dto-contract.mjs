/**
 * Discord slash command <-> DTO contract check (#1307)
 *
 * `discord-command-contract.mjs` already compares registered slash command
 * definitions against the legacy adapter's hand-written option getters.
 * The newer modular DiscordAdapter validates every command's runtime
 * options generically through `mapDiscordCommandOptions`
 * (commandOptionsMapper.ts), whose accepted option types are declared by
 * `SupportedOptionType` in dto/commandOptions.dto.ts. Nothing previously
 * verified that every option builder method used in slashCommands.ts maps
 * onto a type the DTO mapper actually understands -- a command could
 * register an option type the DTO layer doesn't support (or that a future
 * option builder introduces before the DTO catches up), and it would only
 * surface at runtime as an `UNSUPPORTED_OPTION_TYPE` error for a real user.
 *
 * This check closes that gap: it extracts every `addXOption` builder call
 * actually used in the command definitions, and confirms each maps onto a
 * member of `SupportedOptionType`, parsed directly from the DTO source so
 * there is a single source of truth rather than a second hardcoded list.
 */

import ts from "typescript";

/** Discord option builder method name -> the DTO's SupportedOptionType it should map onto. */
const BUILDER_TO_DTO_TYPE = new Map([
  ["addStringOption", "string"],
  ["addIntegerOption", "integer"],
  ["addNumberOption", "number"],
  ["addBooleanOption", "boolean"],
  ["addUserOption", "user"],
  ["addChannelOption", "channel"],
  ["addRoleOption", "role"],
  ["addMentionableOption", "mentionable"],
  ["addAttachmentOption", "attachment"],
]);

function visit(node, callback) {
  callback(node);
  ts.forEachChild(node, (child) => visit(child, callback));
}

function propertyName(expression) {
  return ts.isPropertyAccessExpression(expression)
    ? expression.name.text
    : undefined;
}

function stringValue(node) {
  return node &&
    (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ? node.text
    : undefined;
}

function callChain(expression) {
  const calls = [];
  function collect(node) {
    if (ts.isParenthesizedExpression(node)) {
      collect(node.expression);
    } else if (ts.isCallExpression(node)) {
      collect(node.expression);
      calls.push(node);
    } else if (ts.isPropertyAccessExpression(node)) {
      collect(node.expression);
    }
  }
  collect(expression);
  return calls;
}

/**
 * Extracts {commandName, optionBuilderCalls: [{methodName, optionName}]}
 * for every entry in `slashCommandDefinitions`, including option builder
 * calls this module doesn't recognize (reported separately as unknown).
 */
export function extractCommandOptionBuilderCalls(
  sourceText,
  fileName = "slashCommands.ts"
) {
  const sourceFile = ts.createSourceFile(
    fileName,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );

  let declaration;
  visit(sourceFile, (node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "slashCommandDefinitions"
    ) {
      declaration = node;
    }
  });

  if (
    !declaration ||
    !declaration.initializer ||
    !ts.isArrayLiteralExpression(declaration.initializer)
  ) {
    throw new Error(
      `Could not find slashCommandDefinitions array in ${fileName}`
    );
  }

  return declaration.initializer.elements.map((element) => {
    const calls = callChain(element);
    const nameCall = calls.find(
      (call) => propertyName(call.expression) === "setName"
    );
    const name = nameCall && stringValue(nameCall.arguments[0]);
    if (!name) {
      throw new Error(
        `Found a slash command without a static name in ${fileName}`
      );
    }

    const optionBuilderCalls = [];
    for (const call of calls) {
      const methodName = propertyName(call.expression);
      if (!methodName || !/^add\w+Option$/.test(methodName)) continue;

      const callback = call.arguments[0];
      let optionName;
      if (callback && ts.isArrowFunction(callback)) {
        const innerCalls = callChain(callback.body);
        const innerNameCall = innerCalls.find(
          (inner) => propertyName(inner.expression) === "setName"
        );
        optionName = innerNameCall && stringValue(innerNameCall.arguments[0]);
      }

      optionBuilderCalls.push({ methodName, optionName: optionName ?? "(unknown)" });
    }

    return { name, optionBuilderCalls };
  });
}

/**
 * Parses the `SupportedOptionType` string-literal union directly out of
 * dto/commandOptions.dto.ts, so this check and the DTO stay a single
 * source of truth instead of two lists that can silently drift apart.
 */
export function extractSupportedOptionTypes(
  dtoSourceText,
  fileName = "commandOptions.dto.ts"
) {
  const sourceFile = ts.createSourceFile(
    fileName,
    dtoSourceText,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS
  );

  let types;
  visit(sourceFile, (node) => {
    if (
      ts.isTypeAliasDeclaration(node) &&
      node.name.text === "SupportedOptionType" &&
      ts.isUnionTypeNode(node.type)
    ) {
      types = node.type.types
        .map((member) =>
          ts.isLiteralTypeNode(member) ? stringValue(member.literal) : undefined
        )
        .filter((value) => value !== undefined);
    }
  });

  if (!types) {
    throw new Error(`Could not find SupportedOptionType union in ${fileName}`);
  }

  return types;
}

/**
 * Compares every option builder call used in the slash command
 * definitions against what the DTO layer (SupportedOptionType) actually
 * supports. Returns a list of problems, empty when the contract holds.
 */
export function checkCommandDtoContract(definitionsSource, dtoSource) {
  const commands = extractCommandOptionBuilderCalls(definitionsSource);
  const supportedTypes = new Set(extractSupportedOptionTypes(dtoSource));
  const problems = [];

  for (const command of commands) {
    for (const { methodName, optionName } of command.optionBuilderCalls) {
      const dtoType = BUILDER_TO_DTO_TYPE.get(methodName);

      if (!dtoType) {
        problems.push(
          `command '${command.name}' option '${optionName}' uses an unrecognized ` +
            `option builder '${methodName}' -- add it to BUILDER_TO_DTO_TYPE in ` +
            `discord-command-dto-contract.mjs once the DTO layer supports it.`
        );
        continue;
      }

      if (!supportedTypes.has(dtoType)) {
        problems.push(
          `command '${command.name}' option '${optionName}' maps to DTO type ` +
            `'${dtoType}', which is not in SupportedOptionType -- the DTO layer ` +
            `would reject this option at runtime with UNSUPPORTED_OPTION_TYPE.`
        );
      }
    }
  }

  return problems;
}

export function formatCommandDtoContractProblems(problems) {
  return problems.map((problem) => `  - ${problem}`).join("\n");
}
