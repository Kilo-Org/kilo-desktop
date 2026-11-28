// kilo.chat's fork of @assistant-ui/react-opencode (MIT, ../LICENSE), taken
// from tag `@assistant-ui/react-opencode@0.2.17` (assistant-ui commit
// c67168eef015da3885ee22d4f6aae4f624a681b5) with Desktop's former pnpm patch
// applied as source. Desktop owns it from here: the Kilo v2 rewrite (plan
// steps 9-12) changes it in place, and nothing tracks upstream.
export { useOpenCodeRuntime } from "./useOpenCodeRuntime";
export {
	OpenCodeAttachmentAdapter,
	type OpenCodeAttachmentAdapterOptions,
} from "./openCodeAttachmentAdapter";

export {
	useOpenCodePermissions,
	useOpenCodeQuestions,
	useOpenCodeRuntimeExtras,
	useOpenCodeSession,
	useOpenCodeThreadState,
} from "./hooks";

export { useOpenCodeStreamingTiming } from "./useOpenCodeStreamingTiming";

export {
	createOpenCodeMessageQueue,
	type OpenCodeMessageQueueController,
	type OpenCodeMessageQueueControls,
	type OpenCodeMessageQueueDriver,
	type OpenCodeMessageQueueOptions,
} from "./openCodeMessageQueue";
export {
	createOpenCodeThreadState,
	EMPTY_OPENCODE_THREAD_STATE,
	isQuestionForm,
	questionsOfForm,
	type QuestionPrompt,
} from "./openCodeThreadState";
export {
	createOpenCodeProjectionCache,
	projectOpenCodeThreadMessages,
	projectOpenCodeThreadRepository,
	questionToolCallId,
	setLocalMcpApps,
	toolContentText,
	toolInput,
	visibleMessages,
	type LocalMcpApp,
	type OpenCodeProjectionCache,
} from "./openCodeMessageProjection";
export { getOpenCodeTaskSessionId, SUBAGENT_TOOL } from "./openCodeTaskSession";

export type {
	FormInfo,
	ModelRef,
	OpenCodeClient,
	OpenCodeLoadState,
	OpenCodeMessageSource,
	OpenCodeOlderHistory,
	OpenCodePermissionResponse,
	OpenCodeProjectedThreadMessage,
	OpenCodeRunState,
	OpenCodeRuntime,
	OpenCodeRuntimeBackend,
	OpenCodeRuntimeExtras,
	OpenCodeRuntimeOptions,
	OpenCodeSessionListPage,
	OpenCodeSessionRef,
	OpenCodeThreadControllerLike,
	OpenCodeThreadControllerSnapshot,
	OpenCodeThreadSource,
	OpenCodeThreadState,
	OpenCodeThreadStateSelector,
	OpenCodeUserMessageOptions,
	PendingUserMessage,
	PermissionRequest,
	QuestionAnswer,
	SessionInfo,
	SessionMessageAssistant,
	SessionMessageAssistantReasoning,
	SessionMessageAssistantText,
	SessionMessageAssistantTool,
	SessionMessageInfo,
	SessionMessageUser,
	ToolContent,
	Transcript,
} from "./types";
