# bank-mail-webhook

[English](README.md) | **Tiếng Việt**

Dịch vụ tự host, miễn phí, đọc **email biến động số dư** của ngân hàng, trích xuất giao dịch và gửi một **webhook có chữ ký** tới hệ thống của bạn. Nhờ đó bạn có thể tự động hoá luồng "thanh toán bằng chuyển khoản / QR" mà không cần API ngân hàng trả phí, như một lựa chọn miễn phí và tự chủ thay cho các dịch vụ như SePay hay Casso.

> Dự án không liên kết với bất kỳ ngân hàng nào. Email biến động số dư chỉ là thông báo, không phải bảo đảm tiền đã về: hệ thống nhận webhook của bạn vẫn phải tự quyết định cách xử lý số tiền (xem [Bảo mật](SECURITY.md)).

- **Chỉ** chuyển thông báo chuyển khoản ngân hàng thành webhook. Đây không phải công cụ "email bất kỳ → webhook".
- Phần lõi không biết gì về nơi nhận webhook. Nguồn mail, bộ phân tích (parser) từng ngân hàng và nơi nhận (sink) là các plugin riêng.
- Bạn quyết định cách ghép giao dịch với đơn hàng: dịch vụ chỉ trích một mã từ nội dung chuyển khoản bằng regex do bạn cấu hình (ví dụ `ORD\d{6}`).

## Mục lục

- [Cách hoạt động](#cách-hoạt-động)
- [Ngân hàng được hỗ trợ và trạng thái](#ngân-hàng-được-hỗ-trợ-và-trạng-thái)
- [Bắt đầu nhanh](#bắt-đầu-nhanh)
- [Tài liệu](#tài-liệu)
- [Hạn chế](#hạn-chế)
- [Đóng góp, bảo mật, giấy phép](#đóng-góp-bảo-mật-giấy-phép)

## Cách hoạt động

```
Hộp thư IMAP ──► kiểm tra người gửi ──► parser ngân hàng ──► SQLite ──► webhook có chữ ký
                 allowlist +             mỗi ngân hàng       chống trùng  HMAC-SHA256, thử lại
                 DKIM (DNS của NH)       một parser          outbox       dead-letter, replay
```

1. **Kiểm tra người gửi.** Một mail chỉ được chấp nhận khi địa chỉ `From` duy nhất của nó nằm trong allowlist của ngân hàng **và** có chữ ký DKIM hợp lệ từ chính tên miền của ngân hàng, chữ ký này phải bao phủ `From` và `Message-ID`. Mọi mail còn lại bị bỏ qua và lý do được ghi lại (không bao giờ ghi nội dung mail).
2. **Phân tích.** Parser của từng ngân hàng trích xuất chiều giao dịch, số tiền, thời gian và nội dung.
3. **Lưu và chống trùng.** Giao dịch và các lượt gửi webhook được ghi trong cùng một transaction SQLite. Đọc lại cùng một mail không bao giờ tạo ra sự kiện thứ hai.
4. **Gửi.** Một worker POST sự kiện đã ký với cơ chế thử lại lùi dần theo cấp số nhân, sau đó chuyển vào dead-letter. Bạn có thể phát lại (replay) bằng CLI.

Chi tiết hơn: [docs/architecture.md](docs/architecture.md) (tiếng Anh).

## Ngân hàng được hỗ trợ và trạng thái

Đây là bản MVP. Những gì đã và chưa được kiểm chứng:

| | |
|---|---|
| Ngân hàng | **Sacombank** và **ACB** (thông báo biến động số dư, cả tiền vào và tiền ra). có thể bổ sung thêm ngân hàng khác, mỗi ngân hàng là một parser riêng |
| Nguồn mail | IMAP (IDLE kèm polling dự phòng, tự kết nối lại), chỉ đọc |
| Lưu trữ | SQLite (tích hợp sẵn trong Node 26). Postgres là tuỳ chọn dự kiến |
| Đã kiểm chứng | Unit/integration test; mail Sacombank thật được kiểm tra đầu cuối với bản ghi DNS DKIM thật; image Docker đã được build và chạy |
| Đã chạy thực tế | Người duy trì đã chạy nguồn IMAP với một hộp thư thật trên môi trường production. Các nhà cung cấp mail và ngân hàng khác có thể hành xử khác, vì vậy hãy báo lại những gì bạn gặp |

## Bắt đầu nhanh

Bạn cần: Docker kèm Compose, một hộp thư nhận email thông báo của ngân hàng và đọc được qua IMAP, và một endpoint HTTPS sẽ nhận webhook.

```sh
# 1. Lấy mã nguồn
git clone https://github.com/venom-vu/bank-mail-webhook.git
cd bank-mail-webhook

# 2. Cấu hình
cp config.example.yml config.yml     # sửa imap.user, webhooks[].url, pattern
cp .env.example .env                 # đặt IMAP_PASSWORD và webhook secret
openssl rand -hex 32                 # dùng kết quả làm webhook secret

# 3. Chạy
docker compose up -d
docker compose logs -f               # tìm dòng "imap connected" và "started"

# 4. Kiểm tra
docker compose exec bmw node dist/cli.js txns
```

Mặc định chỉ xử lý mail đến **sau** lần khởi động đầu tiên, nên các giao dịch cũ không bị đẩy lại vào hệ thống của bạn (đặt `imap.backfillDays` nếu muốn thay đổi).

Hướng dẫn từng bước (app password của Gmail, thử với receiver chạy local, đưa vào chạy thật) xem [docs/getting-started.md](docs/getting-started.md) (tiếng Anh).

Chạy không dùng Docker: cần Node **26.15.1** và pnpm **12**, sau đó `pnpm install && pnpm build && node dist/main.js config.yml`.

## Tài liệu

Các tài liệu chi tiết hiện bằng tiếng Anh.

| Hướng dẫn | Nội dung |
|---|---|
| [Getting started](docs/getting-started.md) | Thiết lập hộp thư, chạy lần đầu, kiểm thử đầu cuối, đưa vào chạy thật |
| [Configuration](docs/configuration.md) | Mọi khoá trong `config.yml`, mẫu mã đơn hàng, nhiều nơi nhận |
| [Webhook reference](docs/webhook.md) | Payload sự kiện, xác minh chữ ký (Node.js, Python), thử lại, dead-letter |
| [CLI reference](docs/cli.md) | Xem giao dịch và lượt gửi, replay |
| [Deployment](deploy/README.md) | Docker Compose, host không mount được file, nâng cấp, sao lưu |
| [Troubleshooting](docs/troubleshooting.md) | Mail bị từ chối, không có gì đến, webhook lỗi |
| [Monitoring](docs/monitoring.md) | `/healthz`, cảnh báo delivery chết, kiểm tra uptime |
| [Architecture](docs/architecture.md) | Thành phần, mô hình dữ liệu, đảm bảo khi gửi |
| [Security](SECURITY.md) | Mô hình mối đe doạ, dữ liệu được lưu và ghi log, checklist tăng cường bảo mật |
| [Contributing](CONTRIBUTING.md) | Thiết lập môi trường phát triển, thêm ngân hàng, pull request |

## Hạn chế

- Hiện chỉ có parser cho Sacombank và ACB. Thêm ngân hàng cần có mail mẫu thật ([CONTRIBUTING](CONTRIBUTING.md)).
- Một instance chỉ đọc một hộp thư. Nếu hai ngân hàng gửi thông báo về hai hộp thư khác nhau, hãy chuyển tiếp mail về một hộp thư (chữ ký DKIM vẫn còn nguyên khi forward thông thường) hoặc chạy mỗi hộp thư một instance.
- Mail của Sacombank và ACB không có mã giao dịch mà dịch vụ có thể dựa vào, nên việc chống trùng dùng `Message-ID`. Nếu ngân hàng gửi lại cùng một thông báo dưới dạng mail mới, bạn sẽ nhận sự kiện thứ hai; hãy tự chống trùng ở phía bạn nếu điều này quan trọng.
- Thời gian được đọc theo UTC+7. Mail Sacombank cho đến phút; mail ACB cho đến giây (lấy từ hậu tố do ngân hàng thêm vào cuối nội dung).
- Nội dung do người chuyển tự gõ chỉ đến được sự kiện trong chừng mực ngân hàng chuyển tiếp nó. Hãy thử một giao dịch thật để chắc chắn mã đơn hàng của bạn còn nguyên. ACB thêm tiền tố `IBFT` cho tiền liên ngân hàng (được bỏ khỏi `content`, giữ nguyên trong `raw_content`).
- Chỉ hỗ trợ IMAP. Gmail API push và Microsoft Graph là các nguồn mail dự kiến trong tương lai.
- Việc gửi là at-least-once (ít nhất một lần): bên nhận của bạn phải idempotent theo `txn_id`.

## Đóng góp, bảo mật, giấy phép

- Rất hoan nghênh đóng góp: xem [CONTRIBUTING.md](CONTRIBUTING.md) và [Quy tắc ứng xử](CODE_OF_CONDUCT.md). Các thay đổi được ghi tại [CHANGELOG.md](CHANGELOG.md).
- Báo lỗ hổng bảo mật một cách riêng tư: xem [SECURITY.md](SECURITY.md).
- [MIT](LICENSE)
