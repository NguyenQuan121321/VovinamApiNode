# Hướng dẫn sử dụng bộ Prompt & Spec `v20-alignment`

Thư mục này chứa toàn bộ đặc tả đối chiếu, ranh giới thanh toán và 8 task theo thứ tự để AI Agent nâng cấp `VovinamApiNode` theo tài liệu **`E:\Vovinam_TaiLieu_SoDo`** (bản BA mới nhất, thay cho `E:\Vovinam_TaiLieu`; phần SQL/REST nền trong `E:\Vovinam`), **trừ phần thanh toán do người khác phụ trách**. Quyết định xác thực đã chốt: **bỏ MFA, dùng Redis + CAPTCHA** (xem `DECISIONS_LOG.md`).

## Cách gọi AI Agent làm việc

Mỗi phiên làm việc, copy nguyên mẫu prompt dưới đây (thay `V20-0X` bằng mã task cần chạy):

```text
Hãy đọc lần lượt:
1. .agents/prompts/00-global-contract.md
2. .agents/v20-alignment/00-OVERVIEW-AND-ORCHESTRATOR.md
3. .agents/v20-alignment/01-SPEC-AND-REALITY-AUDIT.md
4. .agents/v20-alignment/02-PAYMENT-BOUNDARY-CONTRACT.md
5. Chỉ 1 task duy nhất: .agents/v20-alignment/tasks/01-architecture-decisions-and-schema.md (hoặc task kế tiếp)

Kiểm tra trạng thái git, code hiện tại trong src/, prisma/schema.prisma và IMPLEMENTATION_PROGRESS.md.
Nếu task có mục quyết định chưa chốt trong DECISIONS_LOG.md, hãy hỏi tôi trước khi sửa code.
Sau khi làm xong đúng phạm vi task đó, chạy đủ các gate kiểm thử, cập nhật openapi.json và IMPLEMENTATION_PROGRESS.md rồi dừng.
```

## Thứ tự chạy chuẩn

1. `tasks/01-architecture-decisions-and-schema.md` — **Bắt buộc chạy đầu tiên** (R1 đã chốt trong `DECISIONS_LOG.md`; chỉ còn D2–D4 cần hỏi bạn, thiết kế schema & migration).
2. `tasks/02-auth-profile-users-rbac.md` — Auth profile, đăng nhập SĐT/email, Users + Roles/Permissions động + ScopeService.
3. `tasks/03-organization-and-staff.md` — Wards, Clubs, Venues, Organization Tree, Lookups, Masters (`master_wards`), Instructors (`club_instructors`).
4. `tasks/04-students-classes-enrollments-schedules.md` — Students v20, Classes, Enrollments (`batch-transfer`), Training Schedules (`sync-schedules`).
5. `tasks/05-attendance-workflow-leaves-evaluations.md` — Attendance workflow + Unlock request/approve, Leaves (`scheduleId`), Evaluations.
6. `tasks/06-belts-promotions-exams-results.md` — Belt Ranks, Promotion bulk-review, Belt Exams + Candidates + Lock/Unlock, Exam Results + CSV import, Belt History.
7. `tasks/07-tuition-reliefs-and-invoices-non-payment.md` — Tuition Rates, Tuition Reliefs, Invoices batch/override (không đụng thanh toán).
8. `tasks/08-announcements-notifications-reports-admin.md` — Announcements fan-out, Notifications `read-all`, Dashboard/Overview, Report Charts, Excel Export, Settings, Audit Log.
