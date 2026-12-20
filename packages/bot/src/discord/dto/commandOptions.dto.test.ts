import { describe, expect, it } from '@jest/globals';
import {
  CommandOptionValidationError,
  describeValidationErrorForOperators,
  userFacingValidationMessage,
} from './commandOptions.dto';

describe('userFacingValidationMessage (#1308)', () => {
  it('returns a stable message per error code', () => {
    const error = new CommandOptionValidationError({
      message: 'Unsupported option type 42 for option \'amount\'',
      code: 'UNSUPPORTED_OPTION_TYPE',
      optionName: 'amount',
      optionType: 42,
    });

    const message = userFacingValidationMessage(error);
    expect(message).toBe('One of the provided options has an unsupported type. (field: amount)');
  });

  it('never includes the raw exception message text', () => {
    const secretLookingMessage = 'Unsupported option type for option \'token\': received sk-super-secret-key-123';
    const error = new CommandOptionValidationError({
      message: secretLookingMessage,
      code: 'INVALID_OPTION_VALUE',
      optionName: 'token',
      receivedValue: 'sk-super-secret-key-123',
    });

    const message = userFacingValidationMessage(error);
    expect(message).not.toContain('sk-super-secret-key-123');
    expect(message).not.toBe(secretLookingMessage);
  });

  it('never includes the received value or declared type', () => {
    const error = new CommandOptionValidationError({
      message: 'irrelevant',
      code: 'INVALID_OPTION_VALUE',
      optionName: 'password',
      optionType: 'string',
      receivedValue: { stack: 'Error: boom\n at secretFunction (/app/secrets.ts:1:1)' },
    });

    const message = userFacingValidationMessage(error);
    expect(message).not.toMatch(/secretFunction|\/app\/secrets/);
    expect(message).not.toContain('string');
  });

  it('falls back to a generic message for an unknown code', () => {
    const error = new CommandOptionValidationError({
      message: 'irrelevant',
      code: 'SOME_FUTURE_CODE' as never,
    });

    expect(userFacingValidationMessage(error)).toBe('One of the provided options is invalid.');
  });

  it('omits the field annotation when no optionName is set', () => {
    const error = new CommandOptionValidationError({
      message: 'irrelevant',
      code: 'MISSING_COMMAND_NAME',
    });

    expect(userFacingValidationMessage(error)).toBe('The command could not be identified.');
  });
});

describe('describeValidationErrorForOperators (#1308)', () => {
  it('reports the received value shape, never the value itself', () => {
    const error = new CommandOptionValidationError({
      message: 'irrelevant',
      code: 'INVALID_OPTION_VALUE',
      optionName: 'password',
      receivedValue: 'hunter2',
    });

    const described = describeValidationErrorForOperators(error);
    expect(described).toEqual({
      code: 'INVALID_OPTION_VALUE',
      optionName: 'password',
      receivedValueType: 'string',
    });
    expect(JSON.stringify(described)).not.toContain('hunter2');
  });
});
