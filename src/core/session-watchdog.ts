import type { Context } from "@earendil-works/chord";
import type { Harness } from "@earendil-works/pi-durable";
import { abortConversation } from "./queue.ts";
import { conversationStatus, sessionsSnapshot } from "./sessions.ts";
import type { SessionIndex } from "./search.ts";
import type { Bot } from "./bot.ts";

/**
 * Last-resort cleanup for conversations stuck busy without any recorded progress. The request budget already bounds a
 * live provider stream (src/auth/request-budget.ts); this watchdog covers what no stream timer can see — a deferred
 * response that never answers, a wedged scheduler task, a jammed commit line — where the thread shows `generating`
 * for hours although nothing can ever finish.
 *
 * A candidate is a thread whose durable state is busy with no running tool, no queued input, no live subagent and no
 * durable activity for `staleMs` (45 minutes by default). Aborts are not answers: the input settles `unanswered` with
 * the aborted reason, so the next user message starts a fresh turn. Right before aborting, the conversation is
 * re-checked so a recovery observed between the scan and the abort is never interrupted.
 */
export type WatchdogOptions = {
	readonly staleMs?: number;
	readonly scanMs?: number;
	readonly log?: (line: string) => void;
};

export type SessionWatchdog = {
	start(): void;
	stop(): void;
};

export const DEFAULT_STALE_MS = 45 * 60 * 1000;
export const DEFAULT_SCAN_MS = 60 * 1000;

type WatchdogBot = Pick<Bot, "harness" | "index" | "conversation">;

/** Split a thread key into channel and key at the FIRST colon; Slack keys contain colons themselves. */
function splitThreadKey(thread: string): { channel: string; key: string } {
	const at = thread.indexOf(":");
	return at === -1 ? { channel: "tui", key: thread } : { channel: thread.slice(0, at), key: thread.slice(at + 1) };
}

export async function staleBusyCandidates(
	harness: Harness,
	index: SessionIndex,
	context: Context,
	now: number,
	staleMs: number,
): Promise<{ thread: string; conversationId: number; idleForMs: number }[]> {
	const snapshot = await sessionsSnapshot(harness, index, context, now);
	const candidates: { thread: string; conversationId: number; idleForMs: number }[] = [];
	for (const session of snapshot.sessions) {
		if (!session.busy) continue;
		if (session.runningTools.length > 0) continue;
		if (session.queued > 0) continue;
		if (session.subagents.length > 0) continue;
		const last = session.lastActivityAt;
		if (last === undefined) continue; // no recorded activity at all: nothing to judge, leave it alone
		const idleForMs = now - last;
		if (idleForMs < staleMs) continue;
		candidates.push({ thread: session.thread, conversationId: session.conversationId, idleForMs });
	}
	return candidates;
}

export function createSessionWatchdog(bot: WatchdogBot, context: Context, options: WatchdogOptions = {}): SessionWatchdog {
	const staleMs = options.staleMs ?? DEFAULT_STALE_MS;
	const scanMs = options.scanMs ?? DEFAULT_SCAN_MS;
	const log = options.log ?? ((line: string) => console.log(`dinobot: session-watchdog: ${line}`));
	let timer: ReturnType<typeof setInterval> | undefined;
	let scanning = false;

	const scan = async () => {
		if (scanning) return;
		scanning = true;
		try {
			const now = Date.now();
			for (const candidate of await staleBusyCandidates(bot.harness, bot.index, context, now, staleMs)) {
				const { channel, key } = splitThreadKey(candidate.thread);
				const conversation = await bot.conversation(channel, key, context).catch(() => undefined);
				if (!conversation) continue;
				// Re-check immediately before aborting: a wedged task may have recovered since the scan.
				const fresh = await conversationStatus(bot.harness, conversation.id, context).catch(() => undefined);
				if (!fresh?.busy || fresh.runningTools.length > 0 || fresh.queued > 0 || fresh.subagents.length > 0) continue;
				log(`aborting ${candidate.thread} (conversation ${candidate.conversationId}): busy without tools or activity for ${Math.round(candidate.idleForMs / 60000)}m`);
				await abortConversation(bot.harness, conversation, context).catch((error) => {
					log(`abort of ${candidate.thread} failed: ${error instanceof Error ? error.message : String(error)}`);
				});
			}
		} catch (error) {
			log(`scan failed: ${error instanceof Error ? error.message : String(error)}`);
		} finally {
			scanning = false;
		}
	};

	return {
		start() {
			if (timer !== undefined) return;
			timer = setInterval(() => void scan(), scanMs);
			timer.unref?.();
		},
		stop() {
			if (timer !== undefined) clearInterval(timer);
			timer = undefined;
		},
	};
}
