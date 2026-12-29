import { translate } from './i18n.js';

/** Shared native chat-fork vocabulary. */
export const forkLabels = {
    actions: translate('chat_fork_labels_conversation_actions'),
    branchBefore: translate('chat_fork_labels_branch_before_this_request'),
    branchAfter: translate('chat_fork_labels_branch_after_this_response'),
    branch: translate('chat_fork_labels_branch_conversation'),
    duplicate: translate('chat_fork_labels_duplicate_conversation'),
    duplicateAction: translate('chat_fork_labels_duplicate_chat'),
    copy: translate('chat_fork_labels_copy_transcript'),
    copyHint: translate('chat_fork_labels_copy_chat_text_only_without_tools_or'),
    copyUnavailable: translate('chat_fork_labels_no_finished_transcript_available_yet'),
    missingSource: translate('chat_fork_labels_start_a_conversation_first'),
    unsupported: translate('chat_fork_labels_update_clawen_to_branch_or_duplicate_chats'),
    managed: translate('chat_fork_labels_team_tasks_cannot_be_forked_use_the'),
    unfinishedTeam: translate('chat_fork_labels_finish_the_team_run_before_branching_or'),
    busy: translate('chat_fork_labels_wait_for_the_current_work_to_finish'),
    incomplete: translate('chat_fork_labels_only_completed_conversations_can_be_forked'),
    duplicateUnavailable: translate('chat_fork_labels_no_complete_chat_history_to_duplicate'),
    sourceChanged: translate('chat_fork_labels_the_source_chat_changed_close_this_preview'),
    invalidBoundary: translate('chat_fork_labels_this_message_is_not_a_complete_fork'),
    you: translate('chat_fork_labels_you'),
    beforeDetail: translate('chat_fork_labels_start_a_new_chat_before_this_request'),
    afterDetail: translate('chat_fork_labels_start_a_new_chat_after_this_response'),
    duplicateDetail: translate('chat_fork_labels_create_a_new_chat_with_the_completed'),
    emptyResponse: translate('chat_fork_labels_empty_response'),
    emptyChat: translate('chat_fork_labels_no_earlier_messages_the_new_chat_starts'),
    contextScope: translate('chat_fork_labels_the_original_stays_unchanged_your_first_new'),
    emptyScope: translate('chat_fork_labels_the_original_stays_unchanged_no_provider_session'),
    cancel: translate('chat_fork_labels_cancel'),
    creating: translate('chat_fork_labels_creating'),
    created: translate('chat_fork_labels_new_conversation_created'),
    copied: translate('chat_fork_labels_conversation_copied'),
    copyFailed: translate('chat_fork_labels_could_not_copy_conversation'),
    branchedChat: translate('chat_fork_labels_branched_chat'),
    duplicatedChat: translate('chat_fork_labels_duplicated_chat'),
    recentContext: translate('chat_fork_labels_recent_context_only_on_first_new_request'),
    independent: translate('chat_fork_labels_independent_conversation'),
};

export function forkMessageCount(count: number): string {
    return count + (count === 1 ? translate('chat_fork_labels_message') : translate('chat_fork_labels_messages'));
}
