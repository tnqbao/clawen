import { t } from './i18n.js';

export const hostText = {
    local: t('Local', 'Cục bộ'),
    thisComputer: t('This computer', 'Máy tính này'),
    localLocation: t('Current local projects, agents and terminal', 'Dự án, agent và terminal cục bộ'),
    executable: t('Execution available', 'Có thể chạy tác vụ'),
    saved: t('Saved profile · discover CLI in chat', 'Cấu hình đã lưu · tìm CLI trong hội thoại'),
    reachable: t('Directory reachable · CLI not verified', 'Truy cập được thư mục · chưa xác minh CLI'),
    helperMissing: t('Local host helper not available', 'Chưa có công cụ kết nối cục bộ'),
    timedOut: t('Directory check timed out', 'Kiểm tra thư mục quá thời gian'),
    unreachable: t(
        'Could not reach the directory. Check the path, host key and SSH public-key access, or WSL installation.',
        'Không truy cập được thư mục. Kiểm tra đường dẫn, host key, khóa SSH hoặc WSL.',
    ),
    runtimeRequired: t('Host management requires the desktop runtime.', 'Quản lý host cần runtime desktop.'),
    editHost: t('Edit host', 'Sửa host'),
    addHost: t('Add host', 'Thêm host'),
    connectionType: t('Connection type', 'Loại kết nối'),
    displayName: t('Display name', 'Tên hiển thị'),
    distribution: t('Distribution', 'Bản phân phối'),
    discoverWSL: t('Find installed WSL distributions', 'Tìm bản phân phối WSL'),
    selectDistribution: t('Select an installed distribution below.', 'Chọn bản phân phối đã cài bên dưới.'),
    noDistributions: t('No distributions found.', 'Không tìm thấy bản phân phối.'),
    unsupportedWSL: t('WSL discovery is only available on Windows.', 'Chỉ phát hiện WSL trên Windows.'),
    unavailableWSL: t('WSL is unavailable or could not be queried.', 'Không thể truy vấn WSL.'),
    hostAddress: t('Host (DNS name or IPv4)', 'Host (tên DNS hoặc IPv4)'),
    sshUser: t('SSH user (optional)', 'Người dùng SSH (không bắt buộc)'),
    port: t('Port', 'Cổng'),
    sshHelp: t(
        'Public-key login and an existing trusted host key are required. This check requires a POSIX host; ' +
        'SSH config aliases, proxy commands and passwords are not supported.',
        'Cần đăng nhập bằng khóa công khai và host key đã được tin cậy. Kiểm tra này chỉ hỗ trợ host POSIX; ' +
        'không hỗ trợ alias trong SSH config, proxy command hoặc mật khẩu.',
    ),
    projectDirectory: t('Absolute project directory', 'Thư mục dự án tuyệt đối'),
    cancel: t('Cancel', 'Hủy'),
    save: t('Save profile', 'Lưu cấu hình'),
    profileSaved: t('Profile saved. No connection was made.', 'Đã lưu cấu hình, chưa kết nối.'),
    profileRemoved: t('Profile removed.', 'Đã xóa cấu hình.'),
    testPath: t('Test path', 'Kiểm tra đường dẫn'),
    testHelp: t('Explicitly check the saved path only', 'Chỉ kiểm tra đường dẫn đã lưu'),
    missingHelper: t('Required helper is unavailable', 'Thiếu công cụ kết nối'),
    edit: t('Edit', 'Sửa'),
    remove: t('Remove', 'Xóa'),
    confirmRemove: t('Confirm remove', 'Xác nhận xóa'),
    description: t(
        'WSL and SSH profiles support read-only chat after explicit CLI discovery and an explicitly started remote terminal. Team tasks and project edits remain local. ' +
        'Testing may start the selected WSL distribution or attempt an SSH public-key connection. No credentials are stored.',
        'WSL/SSH hỗ trợ chat chỉ đọc sau khi bạn yêu cầu tìm CLI và terminal từ xa khi bạn chủ động mở. Tác vụ nhóm và sửa dự án vẫn ở máy cục bộ. ' +
        'Kiểm tra có thể khởi động distro WSL hoặc thử SSH bằng khóa công khai. Không lưu thông tin xác thực.',
    ),
    savedHosts: t('Saved hosts', 'Host đã lưu'),
    newHost: t('+ Add host', '+ Thêm host'),
    working: t('Working…', 'Đang xử lý…'),
} as const;

// Input hints are examples only; no endpoint or user is pre-filled.
export const hostExamples = {
    displayName: t('Development', 'Phát triển'),
    distribution: 'Ubuntu',
    host: 'dev.example.com',
    user: 'developer',
    directory: '/home/developer/project',
} as const;
