import { SessionManager } from "../sessionManager";
import {
  CallbackOrigin,
  callbackOriginMatches,
  unpackCallback,
} from "../callbackUtils";

/**
 * Platform abstraction for bot interactions
 */
export interface BotPlatformAdapter {
  platform: "discord" | "telegram";
  sendMessage(userId: string, message: string): Promise<boolean>;
}

/**
 * Workflow State representing the current progress of a multi-step action
 */
export interface WorkflowState {
  workflowId: string;
  userId: string;
  platform: "discord" | "telegram";
  type: string;
  step: number;
  data: Record<string, unknown>;
  isComplete: boolean;
  expiresAt?: Date;
  originMessageId?: string;
}

/**
 * Result of a workflow step execution
 */
export interface WorkflowResult {
  message: string;
  nextStep?: number;
  isComplete?: boolean;
  data?: Record<string, unknown>;
  /**
   * Optional inline keyboard buttons to attach to the reply.
   * Each inner array represents one row of buttons.
   * Uses the typed callback format from callbackUtils.
   */
  buttons?: Array<Array<{ text: string; callback_data: string }>>;
}

/**
 * Interface for a specific workflow implementation (e.g., Multisig, Swap)
 */
export interface Workflow {
  type: string;
  start(userId: string, platform: "discord" | "telegram"): WorkflowResult;
  processInput(state: WorkflowState, input: string): Promise<WorkflowResult>;
  getStepMessage(state: WorkflowState): string;
  checkPolicy?(
    userId: string,
    platform: "discord" | "telegram",
    data: Record<string, unknown>
  ): Promise<{ allowed: boolean; message?: string }>;
}

/**
 * Bot Workflow Manager
 *
 * Unifies session handling, workflow execution, and backend orchestration.
 * Supports resumable conversations and policy-aware actions.
 */
export class BotWorkflowManager {
  private sessionManager: SessionManager;
  private workflows: Map<string, Workflow> = new Map();
  private activeSessions: Map<string, WorkflowState> = new Map(); // Local cache
  private callbackOrigins: Map<string, CallbackOrigin> = new Map();
  private backendUrl: string;

  constructor(backendUrl?: string) {
    this.backendUrl =
      backendUrl || process.env.BACKEND_URL || "http://localhost:3000";
    this.sessionManager = new SessionManager(this.backendUrl);
  }

  /**
   * Register a workflow type
   */
  registerWorkflow(workflow: Workflow) {
    this.workflows.set(workflow.type, workflow);
  }

  /** Bind the response message that carries this workflow's callback buttons. */
  bindWorkflowMessage(
    userId: string,
    platform: "discord" | "telegram",
    messageId: string
  ): CallbackOrigin | null {
    const state = this.activeSessions.get(this.getSessionKey(userId, platform));
    if (!state || state.isComplete || !state.workflowId || !messageId) {
      return null;
    }

    if (state.originMessageId) {
      this.callbackOrigins.delete(
        this.getMessageKey(platform, state.originMessageId)
      );
    }
    state.originMessageId = messageId;
    const origin = {
      userId: state.userId,
      workflowId: state.workflowId,
      messageId,
    };
    this.callbackOrigins.set(this.getMessageKey(platform, messageId), origin);
    return origin;
  }

  /**
   * Start a new workflow for a user
   */
  async startWorkflow(
    userId: string,
    platform: "discord" | "telegram",
    type: string
  ): Promise<WorkflowResult> {
    const workflow = this.workflows.get(type);
    if (!workflow) {
      return { message: `❌ Workflow type '${type}' not found.` };
    }

    // Check policies if the workflow defines any
    if (workflow.checkPolicy) {
      const policy = await workflow.checkPolicy(userId, platform, {});
      if (!policy.allowed) {
        return {
          message:
            policy.message ||
            `❌ You are not allowed to start this workflow due to policy restrictions.`,
        };
      }
    }

    // Check for existing session in backend
    const existing = await this.sessionManager.getSession(
      userId,
      platform,
      type as "multisig_wizard" | "swap_wizard" | "custom_flow"
    );
    if (existing.success && existing.session && existing.session.isActive) {
      return {
        message:
          `⚠️ You already have an active ${type} session. Type 'cancel' to abort or continue with the current step.\n\n` +
          workflow.getStepMessage(this.mapSessionToState(existing.session)),
      };
    }

    const result = workflow.start(userId, platform);

    // Create new session in backend
    const state: WorkflowState = {
      workflowId: "", // Will be set by backend
      userId,
      platform,
      type,
      step: result.nextStep || 1,
      data: result.data || {},
      isComplete: !!result.isComplete,
    };

    const saved = await this.sessionManager.saveSession({
      userId,
      platform,
      sessionType: type as "multisig_wizard" | "swap_wizard" | "custom_flow",
      step: state.step,
      sessionData: state.data as Record<
        string,
        string | number | boolean | null
      >,
    });

    if (saved.success && saved.session) {
      state.workflowId = saved.session.id;
      this.activeSessions.set(this.getSessionKey(userId, platform), state);
    }

    return result;
  }

  /**
   * Process user input for an active workflow
    * Callback inputs must include the platform-observed ID of their source message.
   */
  async handleInput(
    userId: string,
    platform: "discord" | "telegram",
    input: string,
    callbackMessageId?: string
  ): Promise<WorkflowResult | null> {
    const key = this.getSessionKey(userId, platform);
    let state = this.activeSessions.get(key);

    // If not in cache, try to load from backend (resumable conversation)
    if (!state) {
      const activeSessions = await this.getActiveSessionsForUser(
        userId,
        platform
      );
      if (activeSessions.length > 0) {
        state = activeSessions[0]; // Take the most recent active session
        this.activeSessions.set(key, state);
      }
    }

    if (!state) return null; // No active workflow for this user

    const workflow = this.workflows.get(state.type);
    if (!workflow) return null;

    if (unpackCallback(input)) {
      const callbackMessageKey = callbackMessageId
        ? this.getMessageKey(platform, callbackMessageId)
        : undefined;
      const origin = callbackMessageKey
        ? this.callbackOrigins.get(callbackMessageKey)
        : undefined;
      const actualOrigin = callbackMessageId
        ? {
            userId,
            workflowId: state.workflowId,
            messageId: callbackMessageId,
          }
        : undefined;
      if (
        !callbackMessageKey ||
        !callbackOriginMatches(origin, actualOrigin) ||
        state.originMessageId !== callbackMessageId
      ) {
        return {
          message: "This button does not belong to your active workflow message.",
        };
      }
      this.callbackOrigins.delete(callbackMessageKey!);
      state.originMessageId = undefined;
    }

    const trimmedInput = input.trim().toLowerCase();
    if (["cancel", "abort", "exit"].includes(trimmedInput)) {
      await this.sessionManager.deactivateSession(state.workflowId);
      this.clearWorkflowCallbackOrigins(platform, state);
      this.activeSessions.delete(key);
      return {
        message: `❌ ${state.type} workflow cancelled.`,
        isComplete: true,
      };
    }

    const result = await workflow.processInput(state, input);

    if (result.isComplete || result.nextStep !== undefined) {
      this.clearWorkflowCallbackOrigins(platform, state);
    }

    // Update state
    state.step = result.nextStep ?? state.step;
    state.data = { ...state.data, ...(result.data || {}) };
    state.isComplete = !!result.isComplete;

    // Persist update to backend
    await this.sessionManager.updateSession(state.workflowId, {
      step: state.step,
      sessionData: state.data as Record<
        string,
        string | number | boolean | null
      >,
      isActive: !state.isComplete,
    });

    if (state.isComplete) {
      this.clearWorkflowCallbackOrigins(platform, state);
      this.activeSessions.delete(key);
    }

    return result;
  }

  /**
   * Create a multisig wallet on the backend once a user has explicitly
   * confirmed the signer/threshold configuration (#1302). Unlike
   * {@link checkRiskPolicy}, this never fails open: a network error or
   * backend rejection is reported back as a recoverable or terminal
   * outcome rather than silently treated as success, since the caller
   * must never claim a wallet was created when it wasn't.
   */
  async createMultisigWallet(
    userId: string,
    platform: "discord" | "telegram",
    config: { threshold: number; signers: Array<{ key: string; weight: number }> }
  ): Promise<{ success: boolean; walletId?: string; recoverable?: boolean; error?: string }> {
    try {
      const response = await fetch(`${this.backendUrl}/api/multisig/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userId, platform, ...config }),
      });

      if (!response.ok) {
        // 5xx/429 are transient backend conditions; anything else is a
        // deterministic rejection (bad request, duplicate signer, etc.).
        const recoverable = response.status >= 500 || response.status === 429;
        let error = `Backend rejected multisig creation (${response.status})`;
        try {
          const body = (await response.json()) as { error?: string };
          if (body?.error) error = body.error;
        } catch {
          // Response had no JSON body; keep the generic message.
        }
        return { success: false, recoverable, error };
      }

      const result = (await response.json()) as { walletId: string };
      return { success: true, walletId: result.walletId };
    } catch (error) {
      console.error("Error creating multisig wallet:", error);
      return {
        success: false,
        recoverable: true,
        error: "Could not reach the backend to create the wallet",
      };
    }
  }

  /**
   * Check if a risk level is allowed for a user based on backend preferences
   */
  async checkRiskPolicy(
    userId: string,
    riskLevel: "low" | "medium" | "high"
  ): Promise<{ allowed: boolean; reason?: string }> {
    try {
      const response = await fetch(
        `${this.backendUrl}/api/user/preferences/${userId}/check-risk`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ riskLevel }),
        }
      );

      const result = await response.json();
      return result as { allowed: boolean; reason?: string };
    } catch (error) {
      console.error("Error checking risk policy:", error);
      return { allowed: true }; // Fallback to allowed if service is down
    }
  }

  /**
   * Get active sessions for a user from backend
   */
  private async getActiveSessionsForUser(
    userId: string,
    platform: "discord" | "telegram"
  ): Promise<WorkflowState[]> {
    // Note: The getSession API in sessionManager seems to only return one session per type.
    // We might need to iterate or rely on a specific type if needed.
    // For now, let's check common types.
    const types: Array<"multisig_wizard" | "swap_wizard" | "custom_flow"> = [
      "multisig_wizard",
      "swap_wizard",
      "custom_flow",
    ];
    const results: WorkflowState[] = [];

    for (const type of types) {
      const resp = await this.sessionManager.getSession(userId, platform, type);
      if (resp.success && resp.session && resp.session.isActive) {
        results.push(this.mapSessionToState(resp.session));
      }
    }

    return results;
  }

  private mapSessionToState(session: {
    id: string;
    userId: string;
    platform: string;
    sessionType: string;
    step: number;
    sessionData: Record<string, unknown>;
    isActive: boolean;
  }): WorkflowState {
    return {
      workflowId: session.id,
      userId: session.userId,
      platform: session.platform as "discord" | "telegram",
      type: session.sessionType,
      step: session.step,
      data: session.sessionData,
      isComplete: !session.isActive,
    };
  }

  private getSessionKey(
    userId: string,
    platform: "discord" | "telegram"
  ): string {
    return `${platform}:${userId}`;
  }

  private getMessageKey(
    platform: "discord" | "telegram",
    messageId: string
  ): string {
    return `${platform}:${messageId}`;
  }

  private clearWorkflowCallbackOrigins(
    platform: "discord" | "telegram",
    state: WorkflowState
  ): void {
    if (!state.originMessageId) return;
    this.callbackOrigins.delete(
      this.getMessageKey(platform, state.originMessageId)
    );
    state.originMessageId = undefined;
  }
}

export const botWorkflowManager = new BotWorkflowManager();
