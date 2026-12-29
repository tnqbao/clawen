import { t } from './i18n.js';

/** Shared native chat-fork vocabulary. */
export const forkLabels = {
    actions: t('Conversation actions', 'Thao tác hội thoại'),
    branchBefore: t('Branch before this request', 'Tách trước yêu cầu này'),
    branchAfter: t('Branch after this response', 'Tách sau phản hồi này'),
    branch: t('Branch conversation', 'Tách hội thoại'),
    duplicate: t('Duplicate conversation', 'Nhân bản hội thoại'),
    duplicateAction: t('Duplicate chat', 'Nhân bản hội thoại'),
    copy: t('Copy transcript', 'Sao chép nội dung chat'),
    copyHint: t('Copy chat text only, without tools or error details.', 'Chỉ sao chép lời thoại, không gồm công cụ hoặc chi tiết lỗi.'),
    copyUnavailable: t('No finished transcript available yet.', 'Chưa có nội dung chat hoàn tất.'),
    missingSource: t('Start a conversation first.', 'Hãy bắt đầu hội thoại trước.'),
    unsupported: t('Update Clawen to branch or duplicate chats.', 'Cập nhật Clawen để tách hoặc nhân bản hội thoại.'),
    managed: t('Team tasks cannot be forked. Use the original team run.', 'Không thể tách tác vụ nhóm. Hãy dùng lần chạy nhóm gốc.'),
    unfinishedTeam: t('Finish the team run before branching or duplicating this chat.', 'Hoàn tất lần chạy nhóm trước khi tách hoặc nhân bản hội thoại.'),
    busy: t('Wait for the current work to finish.', 'Chờ công việc hiện tại hoàn tất.'),
    incomplete: t('Only completed conversations can be forked.', 'Chỉ có thể tách hội thoại đã hoàn thành.'),
    duplicateUnavailable: t('No complete chat history to duplicate.', 'Không có lịch sử chat hoàn chỉnh để nhân bản.'),
    sourceChanged: t('The source chat changed. Close this preview and review it again.', 'Hội thoại gốc đã thay đổi. Đóng xem trước và kiểm tra lại.'),
    invalidBoundary: t('This message is not a complete fork boundary.', 'Tin nhắn này chưa phải điểm tách hoàn chỉnh.'),
    you: t('You', 'Bạn'),
    beforeDetail: t('Start a new chat before this request.', 'Tạo hội thoại mới trước yêu cầu này.'),
    afterDetail: t('Start a new chat after this response.', 'Tạo hội thoại mới sau phản hồi này.'),
    duplicateDetail: t('Create a new chat with the completed conversation.', 'Tạo hội thoại mới với hội thoại đã hoàn thành.'),
    emptyResponse: t('Empty response', 'Phản hồi trống'),
    emptyChat: t('No earlier messages. The new chat starts empty.', 'Không có tin nhắn trước đó. Hội thoại mới bắt đầu trống.'),
    contextScope: t('The original stays unchanged. Your first new request includes bounded recent chat context, not a cloned provider session. Team approvals and tool history are not copied.',
        'Hội thoại gốc không thay đổi. Yêu cầu mới đầu tiên chỉ dùng ngữ cảnh trò chuyện gần đây trong giới hạn, không sao chép phiên provider. Quyền phê duyệt nhóm và lịch sử công cụ không được sao chép.'),
    emptyScope: t('The original stays unchanged. No provider session, team approvals or tool history are copied.',
        'Hội thoại gốc không thay đổi. Không sao chép phiên provider, quyền phê duyệt nhóm hoặc lịch sử công cụ.'),
    cancel: t('Cancel', 'Hủy'),
    creating: t('Creating…', 'Đang tạo…'),
    created: t('New conversation created', 'Đã tạo hội thoại mới'),
    copied: t('Conversation copied', 'Đã sao chép hội thoại'),
    copyFailed: t('Could not copy conversation', 'Không thể sao chép hội thoại'),
    branchedChat: t('Branched chat', 'Hội thoại tách'),
    duplicatedChat: t('Duplicated chat', 'Hội thoại nhân bản'),
    recentContext: t('Recent context only on first new request', 'Chỉ dùng ngữ cảnh gần đây ở yêu cầu mới đầu tiên'),
    independent: t('Independent conversation', 'Hội thoại độc lập'),
};

export function forkMessageCount(count: number): string {
    return count + (count === 1 ? t(' message', ' tin nhắn') : t(' messages', ' tin nhắn'));
}
