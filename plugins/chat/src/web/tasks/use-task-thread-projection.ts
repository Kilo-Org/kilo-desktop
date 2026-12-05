import { planSourceOf } from "../plan/use-plan-thread-projection";
import { useChatSessionId } from "../runtime/store/chat-session";
import { useSessionSlice } from "../runtime/store/hooks";
import { projectTaskThread } from "./task-projection";

/** The shown chat's running task list, projected once per stored session. */
export function useTaskThreadProjection() {
	return useSessionSlice(
		useChatSessionId(),
		(session) => projectTaskThread(planSourceOf(session)),
		undefined,
	);
}
