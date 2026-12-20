import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { MultisigWizard } from "../multisigWizard";
import { WorkflowState } from "../services/workflowService";

const VALID_KEY_1 = "G" + "A".repeat(55);
const VALID_KEY_2 = "G" + "B".repeat(55);

function response(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    json: async () => body,
  } as Response;
}

function makeState(step: number, data: Record<string, unknown> = {}): WorkflowState {
  return {
    workflowId: "test",
    userId: "user1",
    platform: "discord",
    type: "multisig_wizard",
    step,
    data,
    isComplete: false,
  };
}

describe("MultisigWizard", () => {
  let wizard: MultisigWizard;

  beforeEach(() => {
    wizard = new MultisigWizard();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe("start()", () => {
    it("asks for the threshold first", () => {
      const result = wizard.start("user1", "discord");
      expect(result.nextStep).toBe(1);
      expect(result.message).toMatch(/threshold/i);
    });
  });

  describe("step 1: threshold", () => {
    it("rejects a non-numeric or out-of-range threshold", async () => {
      const state = makeState(1);
      expect((await wizard.processInput(state, "abc")).message).toMatch(/Invalid threshold/);
      expect((await wizard.processInput(state, "0")).message).toMatch(/Invalid threshold/);
      expect((await wizard.processInput(state, "21")).message).toMatch(/Invalid threshold/);
    });

    it("accepts a valid threshold and advances to step 2", async () => {
      const state = makeState(1);
      const result = await wizard.processInput(state, "2");
      expect(result.nextStep).toBe(2);
      expect(state.data.threshold).toBe(2);
    });
  });

  describe("step 2: signer count", () => {
    it("rejects an out-of-range signer count", async () => {
      const state = makeState(2, { threshold: 2 });
      expect((await wizard.processInput(state, "0")).message).toMatch(/Invalid number of signers/);
      expect((await wizard.processInput(state, "21")).message).toMatch(/Invalid number of signers/);
    });

    it("rejects a signer count below the threshold", async () => {
      const state = makeState(2, { threshold: 3 });
      const result = await wizard.processInput(state, "2");
      expect(result.message).toMatch(/at least equal to the threshold/);
    });

    it("accepts a valid count and advances to step 3", async () => {
      const state = makeState(2, { threshold: 2 });
      const result = await wizard.processInput(state, "3");
      expect(result.nextStep).toBe(3);
      expect(state.data.signers).toEqual([]);
    });
  });

  describe("step 3: signer addresses (#1303)", () => {
    it("rejects a malformed address without echoing the rejected value", async () => {
      const state = makeState(3, { threshold: 1, signers: [] });
      const result = await wizard.processInput(state, "not-a-real-key");
      expect(result.message).toMatch(/Invalid Stellar public key/);
      expect(result.message).not.toContain("not-a-real-key");
    });

    it("rejects an address of the wrong length", async () => {
      const state = makeState(3, { threshold: 1, signers: [] });
      const result = await wizard.processInput(state, "GSHORT");
      expect(result.message).toMatch(/Invalid Stellar public key/);
    });

    it("accepts a valid address and keeps collecting more", async () => {
      const state = makeState(3, { threshold: 2, signers: [] });
      const result = await wizard.processInput(state, VALID_KEY_1);
      expect((state.data.signers as unknown[]).length).toBe(1);
      expect(result.message).toMatch(/You need at least 2 signers total/);
    });

    it("rejects a duplicate signer before advancing", async () => {
      const state = makeState(3, {
        threshold: 1,
        signers: [{ key: VALID_KEY_1, weight: 1 }],
      });
      const result = await wizard.processInput(state, VALID_KEY_1);
      expect(result.message).toMatch(/already been added/);
      expect((state.data.signers as unknown[]).length).toBe(1);
    });

    it("refuses to advance past 'done' with zero signers collected", async () => {
      const state = makeState(3, { threshold: 1, signers: [] });
      const result = await wizard.processInput(state, "done");
      expect(result.message).toMatch(/at least one signer/);
      expect(result.nextStep).toBeUndefined();
    });

    it("advances to step 4 once the user types 'done' with signers present", async () => {
      const state = makeState(3, {
        threshold: 1,
        signers: [{ key: VALID_KEY_1, weight: 1 }],
      });
      const result = await wizard.processInput(state, "done");
      expect(result.nextStep).toBe(4);
    });
  });

  describe("step 4: weights", () => {
    it("skips weight configuration entirely for a single signer", async () => {
      const state = makeState(4, {
        threshold: 1,
        signers: [{ key: VALID_KEY_1, weight: 1 }],
      });
      const result = await wizard.processInput(state, "irrelevant");
      expect(result.nextStep).toBe(5);
    });

    it("rejects a malformed weight-assignment command", async () => {
      const state = makeState(4, {
        threshold: 1,
        signers: [
          { key: VALID_KEY_1, weight: 1 },
          { key: VALID_KEY_2, weight: 1 },
        ],
      });
      const result = await wizard.processInput(state, "notanumber");
      expect(result.message).toMatch(/Invalid format/);
    });

    it("rejects an out-of-range signer index", async () => {
      const state = makeState(4, {
        threshold: 1,
        signers: [
          { key: VALID_KEY_1, weight: 1 },
          { key: VALID_KEY_2, weight: 1 },
        ],
      });
      const result = await wizard.processInput(state, "5 2");
      expect(result.message).toMatch(/Invalid signer number/);
    });

    it("applies a valid weight assignment and stays on step 4", async () => {
      const state = makeState(4, {
        threshold: 1,
        signers: [
          { key: VALID_KEY_1, weight: 1 },
          { key: VALID_KEY_2, weight: 1 },
        ],
      });
      const result = await wizard.processInput(state, "1 3");
      expect((state.data.signers as Array<{ weight: number }>)[0].weight).toBe(3);
      expect(result.nextStep).toBe(4);
    });

    it("advances to step 5 on 'done'", async () => {
      const state = makeState(4, {
        threshold: 1,
        signers: [
          { key: VALID_KEY_1, weight: 1 },
          { key: VALID_KEY_2, weight: 1 },
        ],
      });
      const result = await wizard.processInput(state, "done");
      expect(result.nextStep).toBe(5);
    });
  });

  describe("step 5 + completion: backend wallet creation (#1302)", () => {
    function confirmedState(): WorkflowState {
      return makeState(5, {
        threshold: 2,
        signers: [
          { key: VALID_KEY_1, weight: 1 },
          { key: VALID_KEY_2, weight: 1 },
        ],
      });
    }

    it("cancels on 'no' without calling the backend", async () => {
      const fetchSpy = jest.spyOn(global, "fetch");
      const result = await wizard.processInput(confirmedState(), "no");
      expect(result.message).toMatch(/cancelled/);
      expect(result.isComplete).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("re-prompts on unrecognized input without calling the backend", async () => {
      const fetchSpy = jest.spyOn(global, "fetch");
      const result = await wizard.processInput(confirmedState(), "maybe");
      expect(result.message).toMatch(/yes.*confirm|no.*cancel/i);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("rejects before calling the backend when total weight is below threshold", async () => {
      const fetchSpy = jest.spyOn(global, "fetch");
      const state = makeState(5, {
        threshold: 5,
        signers: [{ key: VALID_KEY_1, weight: 1 }],
      });
      const result = await wizard.processInput(state, "yes");
      expect(result.message).toMatch(/Configuration invalid/);
      expect(result.isComplete).toBe(true);
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it("creates the wallet and reports success only after the backend confirms it", async () => {
      jest.spyOn(global, "fetch").mockImplementation(async () =>
        response({ walletId: "wallet-123" })
      );

      const result = await wizard.processInput(confirmedState(), "yes");
      expect(result.isComplete).toBe(true);
      expect(result.message).toContain("wallet-123");
      expect(result.message).toMatch(/created/i);
    });

    it("never claims success when the backend rejects the request", async () => {
      jest.spyOn(global, "fetch").mockImplementation(async () =>
        response({ error: "duplicate signer set" }, 400)
      );

      const result = await wizard.processInput(confirmedState(), "yes");
      expect(result.message).not.toMatch(/created/i);
      expect(result.message).toMatch(/failed/i);
      expect(result.message).toContain("duplicate signer set");
      expect(result.isComplete).toBe(true);
    });

    it("treats a 5xx backend failure as recoverable, not a terminal failure", async () => {
      jest.spyOn(global, "fetch").mockImplementation(async () => response({}, 503));

      const result = await wizard.processInput(confirmedState(), "yes");
      expect(result.message).not.toMatch(/created/i);
      expect(result.isComplete).toBe(false);
      expect(result.message).toMatch(/try again/i);
    });

    it("treats a network/timeout failure as recoverable, never claiming success", async () => {
      jest.spyOn(global, "fetch").mockImplementation(async () => {
        throw new Error("ETIMEDOUT");
      });

      const result = await wizard.processInput(confirmedState(), "yes");
      expect(result.message).not.toMatch(/created/i);
      expect(result.isComplete).toBe(false);
    });
  });
});
