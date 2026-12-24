import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import { describeAsk } from "../core/ask.ts";
import type { createSourcePrivateConnection } from "../core/source-private-connection.ts";
import type { LoadedPlugin } from "../plugins/types.ts";

/** The existing native plugin tool wrapper derives conversation and signal from the invocation, not from model args.
 * It deliberately receives only metadata functions, never host registration, authentication or capture methods. */
export function sourcePrivateConnectionExtension(connection: Pick<ReturnType<typeof createSourcePrivateConnection>, "prepare" | "observe">): LoadedPlugin {
	const params = { type: "object", properties: {}, additionalProperties: false } as const;
	const invoke = (operation: "prepare" | "observe"): LoadedPlugin["tools"][number]["execute"] => async (args, caller) => {
		if (!args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).length) return { state: "invalid_arguments" };
		const id = Number(caller.conversationId);
		if (!Number.isSafeInteger(id) || id <= 0 || String(id) !== caller.conversationId || caller.signal?.aborted) return { state: "unavailable" };
		const context = caller.signal ? withAbortSignal(caller.signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
		try {
			if (operation === "observe") return await connection.observe(id as ConversationId, context);
			const ask = await connection.prepare(id as ConversationId, context);
			return { state: "awaiting_human", askId: ask.id, prompt: describeAsk(ask) };
		} catch (error) {
			// Never emit callback messages, contents, or other conversations' records.
			const reason = error instanceof Error && /^SOURCE_PRIVATE_[A-Z_]+$/.test(error.message) ? error.message : "SOURCE_PRIVATE_UNAVAILABLE";
			return { state: "unavailable", reason };
		}
	};
	return { id: "source_private_connection", tools: [
		{ name: "source_private_connection_prepare", description: "Open a deny-default human question for this conversation's already host-registered exact Source scope. Does not read bodies or grant access.", inputSchema: params, execute: invoke("prepare") },
		{ name: "source_private_connection_status", description: "Observe current native Source scope metadata for this conversation. No registration, authorization, or body access.", inputSchema: params, readOnly: true, execute: invoke("observe") },
	] };
}
