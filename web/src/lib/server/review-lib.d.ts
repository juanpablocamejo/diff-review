declare module '$review/lib/git.mjs' {
	export function assertGitRepo(repo: string): string;
	export function tryResolveGitRoot(cwd: string): string | null;
	export function listBranches(repo: string): {
		branches: string[];
		current: string;
		defaultBase: string;
	};
	export function getRemoteUrl(repo: string, preferred?: string): string;
	export function showFileLines(repo: string, rev: string, path: string): string[] | null;
	export function resolveRev(repo: string, ref: string): string;
	export function branchTips(
		repo: string,
		branch: string,
		base: string
	): { branchSha: string; baseSha: string };
	export function branchBehind(
		repo: string,
		branch: string
	): { branch: string; upstream: string | null; behind: number; local: boolean };
	export function fastForwardBranch(
		repo: string,
		branch: string
	): { branch: string; upstream: string | null; behind: number; local: boolean };
	export function fingerprint(branchSha: string, baseSha: string): string | null;
	export function reportId(branchSha: string, baseSha: string): string;
}

declare module '$review/lib/output-name.mjs' {
	export const OUTPUT_PREFIX: string;
	export const OUTPUT_PREFIX_LEGACY: string;
	export const OUTPUT_FILENAME_LEGACY: string;
	export const OUTPUT_FILENAME_RE: RegExp;
	export function makeOutputFilename(input?: {
		branchSha?: string;
		baseSha?: string;
		diffHash?: string;
	}): string;
	export function makeStampedOutputFilename(input?: {
		branchSha?: string;
		baseSha?: string;
		now?: Date;
	}): string;
	export function isOutputFilename(name: string): boolean;
	export const OUTPUT_DIR: string;
	export function outputRelPath(filename: string): string;
	export function chatRelPath(filename: string): string;
}

declare module '$review/lib/prompt.mjs' {
	export const OUTPUT_SCHEMA_BLOCK: string;
	export const OUTPUT_FILENAME_LEGACY: string;
	export function makeOutputFilename(input?: {
		branchSha?: string;
		baseSha?: string;
		diffHash?: string;
	}): string;
	export function makeStampedOutputFilename(input?: {
		branchSha?: string;
		baseSha?: string;
		now?: Date;
	}): string;
	export function isOutputFilename(name: string): boolean;
	export const OUTPUT_DIR: string;
	export function outputRelPath(filename: string): string;
	export function validateCliCommand(filename?: string): string;
	/** Reglas de resolution del prompt Resolver. El prompt de Actualizar no las usa. */
	export const FIX_RESOLUTION_RULES: string;
	export function outputSchemaBlock(meta: {
		source?: string;
		repo?: string;
		branch?: string;
		base?: string;
		remoteUrl?: string;
	}): string;
	export function buildPrompt(
		meta: {
			source?: string;
			repo?: string;
			branch?: string;
			base?: string;
			remoteUrl?: string;
		},
		opts?: {
			outputFilename?: string;
			scope?: string;
			acp?: boolean;
			diffRelPath?: string | null;
			mergeBase?: string;
			branchSha?: string;
			baseSha?: string;
			files?: Array<{ path: string; changeType?: string }>;
			ignored?: string[];
			ignoreGlobs?: string[];
			includesWorktree?: boolean;
			diffFingerprint?: string;
		}
	): string;
	export function buildUpdatePrompt(
		meta: {
			source?: string;
			repo?: string;
			branch?: string;
			base?: string;
			remoteUrl?: string;
		},
		opts: {
			outputFilename: string;
			scope?: string;
			diffRelPath?: string | null;
			diffFingerprint?: string;
			includesWorktree?: boolean;
			acp?: boolean;
		}
	): string;
}

declare module '$review/lib/review-prep.mjs' {
	export function prepareReviewPromptOpts(input: {
		repo: string;
		branch: string;
		base?: string;
		outputFilename?: string;
		acp?: boolean;
	}): {
		outputFilename: string;
		acp: boolean;
		diffRelPath: string | null;
		diffFingerprint: string;
		diffHash: string;
		dirty: boolean;
		empty: boolean;
		includesWorktree: boolean;
		mergeBase?: string;
		branchSha?: string;
		baseSha?: string;
		files: Array<{ path: string; changeType?: string }>;
		ignored: string[];
		ignoreGlobs: string[];
	};
}

declare module '$review/lib/json-payload.mjs' {
	export function decodePayload(text: string): unknown;
}

declare module '$review/lib/pick-folder.mjs' {
	export function pickFolder(): Promise<string | null>;
}

/* pickFolder de producción vive en $lib/server/pick-folder */

declare module '$review/lib/remote-repo.mjs' {
	export function looksLikeGitUrl(value: string): boolean;
	export function normalizeGitUrl(url: string): string;
	export function listRemoteBranches(url: string): {
		branches: string[];
		current: string;
		defaultBase: string;
	};
	export function ensureRemoteWorktree(url: string, branch: string, base?: string): string;
}

declare module '$review/lib/extract.mjs' {
	export function extractBranchDiff(opts: {
		repo: string;
		branch: string;
		base?: string;
		cachedDiff?: string | null;
	}): {
		files: Array<{
			path: string;
			oldPath?: string;
			changeType: string;
			diff: string;
			group?: string;
		}>;
		mergeBase?: string;
		branchSha?: string;
		baseSha?: string;
		context?: { ignored?: string[] };
		notes?: string[];
		[key: string]: unknown;
	};
	export function loadBranchDiff(opts: {
		repo: string;
		branch: string;
		base?: string;
		filename?: string;
	}): {
		files: Array<{
			path: string;
			oldPath?: string;
			changeType: string;
			diff: string;
			group?: string;
		}>;
		mergeBase?: string;
		branchSha?: string;
		baseSha?: string;
		context?: { ignored?: string[] };
		notes?: string[];
		[key: string]: unknown;
	};
	export function parseGitDiffFiles(text: string): Array<{
		path: string;
		oldPath?: string;
		changeType: string;
		hunkDiff: string;
	}>;
}

declare module '$review/lib/review.mjs' {
	export function parseLineRange(value: unknown): { side: 'new' | 'old'; start: number; end: number } | null;
	export function buildReview(opts: { skeleton: unknown; payload: unknown; notes?: string[] }): {
		intent: string;
		groups: unknown[];
		blocks: unknown[];
		findings: unknown[];
		skipped: unknown[];
		files: Array<{
			path: string;
			oldPath?: string;
			changeType: string;
			diff: string;
			group?: string;
		}>;
		notes?: string[];
		[key: string]: unknown;
	};
}

declare module '$review/lib/agents.mjs' {
	export type ModelOption = { value: string; label: string; hint?: string };
	export type AgentDef = {
		id: string;
		label: string;
		bins: string[];
		models: ModelOption[];
		acp?: (ctx: { path: string }) => {
			file: string;
			args: string[];
			sessionMeta?: Record<string, unknown>;
		};
	};
	export type DetectedAgent = { def: AgentDef; path: string };
	export const AGENTS: AgentDef[];
	export const AGENT_DEFAULT_MODEL: string;
	export function detectAgents(): DetectedAgent[];
	export function modelChoices(def: AgentDef): { options: ModelOption[]; initialValue: string };
	export function resolvedRunModel(def: AgentDef, model?: string): string;
}

declare module '$review/lib/model-label.mjs' {
	export type FormattedModelOption = {
		title: string;
		badges: string[];
		label: string;
		hint?: string;
	};
	export type ModelSelectOption = {
		value: string;
		label: string;
		hint?: string;
		title?: string;
		badges?: string[];
	};
	export function modelSlug(s: string): string;
	export function humanizeModelId(id: string): string;
	export function compactModelMeta(raw: string): string[];
	export function formatModelOption(name: string, value: string): FormattedModelOption;
	export function modelOptionLabel(name: string, value: string): string;
	export function defaultModelOptionLabel(
		current: { value: string; name: string } | undefined,
		configuredOptionLabel?: string
	): string;
	export function sortModelSelectOptions<T extends { value: string; label?: string; title?: string }>(
		options: T[]
	): T[];
	export function liveModelsHaveCatalog(models: { value: string; name?: string }[] | undefined): boolean;
	export function buildAcpModelSelectOptions(
		live: { models: { value: string; name: string }[]; currentModel: string },
		fixed: { options: { value: string; label: string; hint?: string }[]; initialValue?: string }
	): { options: ModelSelectOption[]; initialValue: string };
}

declare module '$review/lib/models-cache.mjs' {
	export const MODELS_CACHE_TTL_MS: number;
	export function modelsCachePath(home?: string): string;
	export function readModelsCache(
		agentId: string,
		opts?: { home?: string; now?: number; ttlMs?: number }
	): { models: { value: string; name: string }[]; currentModel: string; fetchedAt: string } | null;
	export function writeModelsCache(
		agentId: string,
		data: { models: { value: string; name: string }[]; currentModel?: string },
		opts?: { home?: string; now?: number }
	): void;
}

declare module '$review/lib/acp-policy.mjs' {
	export type PolicyMode = 'review' | 'ask' | 'edit' | 'fix';
	export type Decision = { allow: boolean; reason: string };
	export function decidePermission(
		toolCall: unknown,
		ctx: { repo: string; outputFilename: string; mode: PolicyMode }
	): Decision;
	export function toolCallCommand(toolCall: unknown): string;
	export function toolCallLabel(toolCall: unknown, command?: string): string;
	export function humanizePolicyReason(reason: string): string;
}

declare module '$review/lib/acp.mjs' {
	import type { SessionUpdate, ToolCallUpdate } from '@agentclientprotocol/sdk';
	import type { DetectedAgent } from '$review/lib/agents.mjs';
	import type { Decision } from '$review/lib/acp-policy.mjs';
	export class AcpAuthRequiredError extends Error {
		name: 'AcpAuthRequiredError';
		methods: unknown[];
		agentId: string;
		agentLabel: string;
		constructor(
			message: string,
			info?: { methods?: unknown[]; agentId?: string; agentLabel?: string }
		);
	}
	export type AcpSession = {
		sessionId: string;
		resumed: boolean;
		models: { value: string; name: string }[];
		currentModel: string;
		modelWarning?: string;
		supportsLogout: boolean;
		setModel: (model: string) => Promise<{ currentModel: string; warning?: string }>;
		prompt: (text: string) => Promise<{ stopReason: string }>;
		cancel: () => Promise<void>;
		logout: () => Promise<void>;
		close: () => void;
		closed: Promise<void>;
		stderrTail: () => string;
	};
	export function supportsAcp(agent: DetectedAgent): boolean;
	export function listAcpModels(
		agent: DetectedAgent,
		opts: { cwd: string; timeoutMs?: number }
	): Promise<{ models: { value: string; name: string }[]; currentModel: string }>;
	export function listAcpModelsCached(
		agent: DetectedAgent,
		opts: { cwd: string; timeoutMs?: number; force?: boolean }
	): Promise<{ models: { value: string; name: string }[]; currentModel: string; fromCache: boolean }>;
	export function startAcpSession(
		agent: DetectedAgent,
		opts: {
			cwd: string;
			model?: string;
			resumeSessionId?: string;
			decide: (toolCall: ToolCallUpdate) => Decision;
			onUpdate?: (update: SessionUpdate) => void;
			onPermission?: (toolCall: ToolCallUpdate, decision: Decision) => void;
			onDeniedPermission?: (
				toolCall: ToolCallUpdate,
				decision: Decision
			) => Promise<boolean | { allow: boolean; always?: boolean }>;
			onExit?: (info: { code: number | null; stderr: string }) => void;
		}
	): Promise<AcpSession>;
}

declare module '$review/lib/agent-login.mjs' {
	export type LoginCommand = {
		bin: string;
		args: string[];
		display: string;
		env?: Record<string, string>;
	};
	export type AuthMethodKind = 'agent' | 'terminal' | 'terminal-meta' | 'unknown';
	export function normalizeCopilotLoginHost(host?: string | null): string;
	export function withCopilotLoginHost(
		cmd: LoginCommand,
		host?: string | null
	): LoginCommand;
	export function loginCommand(
		agentId: string,
		opts?: { host?: string | null }
	): LoginCommand | null;
	export function logoutCommand(agentId: string): LoginCommand | null;
	export function agentAccountStatus(agentId: string): {
		agentId: string;
		loggedIn: boolean;
		accountLabel: string | null;
		detail: string | null;
		source: 'gh' | 'claude' | 'env' | 'unknown' | null;
		warnings: string[];
	};
	export function copilotTokenEnvOverrides(env?: NodeJS.ProcessEnv): string[];
	export function listGhAuthAccounts(opts?: {
		env?: NodeJS.ProcessEnv;
		run?: typeof import('node:child_process').spawnSync;
	}): { host: string; user: string; active: boolean }[];
	export function logoutGhAuthAccounts(opts?: {
		env?: NodeJS.ProcessEnv;
		run?: typeof import('node:child_process').spawnSync;
		host?: string | null;
	}): {
		ok: boolean;
		loggedOut: { host: string; user: string }[];
		warnings: string[];
	};
	export function runAgentLogout(
		agentId: string,
		opts?: {
			host?: string | null;
			env?: NodeJS.ProcessEnv;
			cwd?: string;
		}
	): Promise<{ ok: boolean; steps: string[]; warnings: string[] }>;
	export function claudeCliLoginArgs(method?: unknown): string[];
	export function classifyAuthMethod(method: unknown): AuthMethodKind;
	export function groupAuthMethods(authMethods: unknown[]): {
		agent: unknown[];
		terminal: unknown[];
		terminalMeta: unknown[];
		unknown: unknown[];
	};
	export function looksLikeAuthFailure(text: string): boolean;
	export function authFailureMessage(
		agentId: string,
		agentLabel: string,
		detail: string
	): string | null;
	export function loginIncompleteMessage(): string;
	export function loginWaitingMessage(): string;
	export function isAuthRequiredError(err: unknown): boolean;
	export function authMethodsFromError(err: unknown): unknown[];
	export function pickLoginAuthMethod(methods?: unknown[]): unknown | null;
	export function resolveLoginCommand(
		agent: { def: { id: string; acp?: (ctx: { path: string }) => unknown }; path: string },
		method?: unknown
	): LoginCommand;
	export type LoginLaunchMode = 'inherit' | 'hidden' | 'external';
	export function canInheritLoginTty(opts?: { external?: boolean }): boolean;
	export function resolveLoginLaunchMode(opts?: {
		wait?: boolean;
		external?: boolean;
	}): LoginLaunchMode;
	export function openLoginTerminal(agentIdOrCmd: string | LoginCommand): { display: string };
	export function runLoginTerminal(
		cmd: LoginCommand,
		opts?: { wait?: boolean; cwd?: string; external?: boolean }
	): Promise<{ display: string; code: number | null; mode: LoginLaunchMode }>;
	export function withAgentLoginRetry<T>(
		op: () => Promise<T>,
		opts: {
			agent: { def: { id: string; label: string; acp?: Function }; path: string };
			cwd?: string;
			priorError?: unknown;
			askToLogin: (info: {
				message: string;
				agentLabel: string;
				displayCmd: string;
			}) => Promise<boolean>;
			pickCopilotHost?: () => Promise<string | null | undefined | false>;
			onStatus?: (msg: string) => void;
			runTerminal?: typeof runLoginTerminal;
		}
	): Promise<
		| { ok: true; value: T }
		| { ok: false; cancelled: true; error: unknown }
		| { ok: false; cancelled: false; error: unknown }
	>;
}

declare module '$review/lib/review-scope.mjs' {
	export type ReviewScope = 'review' | 'explain';
	export const REVIEW_SCOPES: ReviewScope[];
	export function normalizeScope(value: unknown): ReviewScope;
	export function reviewScopeOf(payload: unknown): ReviewScope;
	export function describeReview(payload: unknown): {
		scope: ReviewScope;
		findingCount: number;
		triagedCount: number;
	};
	export function findingsLossLabel(info?: { findingCount?: number; triagedCount?: number }): string;
}

declare module '$review/lib/review-meta.mjs' {
	export function stampReviewProvenance(
		filePath: string,
		provenance: {
			agent?: string;
			model?: string;
			modelLabel?: string;
			generatedAt?: string;
			diffFingerprint?: string;
			agentSession?: { agentId: string; sessionId: string; outputFilename: string };
			scope?: string;
		}
	): boolean;
}

declare module '$review/lib/check-report.mjs' {
	export type CheckResult = { ok: boolean; errors: string[]; notes: string[]; file: string };
	export function checkReportFile(
		filePath: string,
		opts?: { repo?: string; branch?: string; base?: string; cwd?: string; paths?: string[] }
	): CheckResult;
	export function formatCheckReport(file: string, command: string, result: CheckResult): string;
}

declare module '$review/lib/review-catalog.mjs' {
	export type ReviewCatalogEntry = {
		id: string;
		repo: string;
		branch: string;
		base: string;
		savedAt: string;
		groupCount: number;
		blockerCount: number;
		qualityCount: number;
		intent: string;
		outputFilename: string;
		agent?: string;
		model?: string;
		scope?: 'explain';
	};
	export function viewerIdOf(payload: unknown): string;
	export function stampViewerId(filePath: string, preferred?: string): string;
	export function collectReviewJson(repoRoot: string): {
		name: string;
		fullPath: string;
		location: 'dir' | 'root';
		mtimeMs: number;
	}[];
	export function listReviewCatalog(
		repoRoot: string,
		hints?: { filename?: string; viewerId?: string }[]
	): ReviewCatalogEntry[];
	export function findReviewInRepo(
		repoRoot: string,
		query?: { viewerId?: string; filename?: string }
	): { filename: string; payload: unknown; viewerId: string; location: 'dir' | 'root' } | null;
	export function deleteReviewJson(repoRoot: string, filename: string, viewerId?: string): boolean;
	export function adoptReviewFile(
		repoRoot: string,
		item: { filename?: string; viewerId?: string; payload?: unknown }
	): { filename: string; viewerId: string; status: 'stamped' | 'kept' | 'written' | 'missing' };
	export function ensureFileViewerId(
		repoRoot: string,
		filename: string,
		preferred?: string
	): { filename: string; viewerId: string } | null;
}

declare module '$review/lib/review-dir.mjs' {
	export type SessionRef = { agentId: string; sessionId: string; model?: string; updatedAt?: string };
	export const OUTPUT_DIR: string;
	export function reviewDir(repoRoot: string): string;
	export function ensureReviewDir(repoRoot: string): string;
	export function companionPaths(repoRoot: string, filename: string): {
		json: string;
		diff: string;
		session: string;
		chat: string;
	};
	export function locateReviewFile(repoRoot: string, filename: string): string | null;
	export function writeDiffCache(repoRoot: string, filename: string, refs: { branch: string; base: string }): string | null;
	export function writeDiffText(repoRoot: string, filename: string, text: string): string;
	export function readDiffCache(repoRoot: string, filename: string): string | null;
	export function readSessionRef(repoRoot: string, filename: string): SessionRef | null;
	export function writeSessionRef(repoRoot: string, filename: string, ref: SessionRef): SessionRef;
	export function writeHandoffChat(repoRoot: string, filename: string, text: string): string;
}
