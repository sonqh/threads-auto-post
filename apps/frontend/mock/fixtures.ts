import type { Post } from "../src/types.ts";

export type MockPost = Post & { publishedAt?: string; revision: number };

export function seed(origin: string) {
  const now = Date.now();
  const minutes = (offset: number) => new Date(now + offset * 60_000).toISOString();
  const accounts = ["Góc lập trình", "Cà phê cuối tuần", "Studio cũ"].map((name, i) => ({
    id: `mock-account-${i + 1}`,
    accountName: `[Mock] ${name}`,
    threadsUserId: String(10001 + i),
    threadsUserName: ["dev.notes", "weekend.brew", "old.studio"][i],
    status: i === 2 ? "EXPIRED" : "ACTIVE",
    isDefault: i === 0,
    createdAt: minutes(-43200),
  }));

  const posts: MockPost[] = [];
  function add(content: string, fields: Partial<MockPost> = {}, account = 0) {
    const id = `mock-post-${posts.length + 1}`;
    const createdAt = minutes(-60 * (posts.length + 1));
    posts.push({
      _id: id, threadsAccountId: accounts[account].id, content, createdAt,
      updatedAt: createdAt, revision: 0, postType: "TEXT", imageUrls: [], status: "DRAFT",
      ...(fields.status === "PUBLISHED" && {
        threadsPostId: `threads-${id}`, latestPublishedExecutionId: `run-${id}`,
        publishedAt: minutes(-posts.length * 30), updatedAt: minutes(-posts.length * 30),
      }),
      ...fields,
    });
  }

  add("Bạn thường review PR từ test hay từ code?\n\nMình đọc test trước để hiểu hành vi nào cần giữ lại.", {
    topic: "Code review", comment: "Nếu PR chưa có test, bạn bắt đầu từ đâu?",
  });
  add("Vite và React trong một dự án nhỏ. Vuốt để xem hai công cụ mình dùng mỗi ngày.", {
    postType: "CAROUSEL", imageUrls: [`${origin}/vite.svg`, `${origin}/src/assets/react.svg`],
  });
  add("Một phút xem lại luồng deploy từ máy local lên staging.", {
    postType: "VIDEO", videoUrl: "https://example.invalid/deploy.mp4",
  });
  add("Tối nay cùng debug một lỗi chỉ xuất hiện khi chạy song song.", {
    status: "SCHEDULED", scheduledAt: minutes(90),
    scheduleConfig: { pattern: "ONCE", scheduledAt: minutes(90) },
  });
  add("Đang build gì cuối tuần này? Khoe một tấm screenshot nhé 👇", {
    status: "PUBLISHING", publishingExecutionId: "run-active",
    publishingProgress: { status: "publishing", startedAt: minutes(-1), currentStep: "Uploading media" },
    postType: "IMAGE", imageUrls: [`${origin}/vite.svg`],
  });
  add("Mình đã giảm thời gian chạy test từ 8 phút xuống 3 phút bằng cách tách fixture.", {
    status: "PUBLISHED", comment: "Chi tiết cách tách fixture ở phần tiếp theo.",
    commentStatus: "FAILED", commentError: "Comment request timed out",
  });
  add("Ba lỗi mình gặp khi chuyển từ JavaScript sang TypeScript.", {
    status: "FAILED", publishingExecutionId: "preview-retry", error: "Rate limit reached. Try again later.",
  });
  add("Checklist trước khi release cuối tuần.", {
    status: "FAILED", publishingNeedsReview: true, error: "Publish result unknown. Verify on Threads.",
  });
  add("React DevTools giúp mình tìm ra component render thừa chỉ trong vài phút.", {
    postType: "IMAGE", imageUrls: [`${origin}/src/assets/react.svg`],
  });
  add("Thứ Bảy này bạn thích cold brew hay cà phê sữa đá?", {}, 1);
  add("Thử pha V60 với 15g cà phê và 240g nước. Vị ngọt rõ hơn hẳn.", { status: "PUBLISHED" }, 1);
  add("Nhật ký rang hạt tuần này có gì mới?", {
    status: "SCHEDULED", scheduledAt: minutes(1440),
    scheduleConfig: { pattern: "WEEKLY", scheduledAt: minutes(1440), daysOfWeek: [new Date(minutes(1440)).getDay()] },
  }, 1);

  const topics = ["React", "TypeScript", "Redis", "MongoDB", "Node.js", "Vite", "Docker", "Git"];
  const prompts = [
    "Bạn ước mình biết điều gì khi mới học",
    "Bạn dùng công cụ nào để debug",
    "Bạn sẽ chọn tài liệu nào để học lại",
    "Điều gì khiến bạn quyết định dùng",
    "Bạn hay gặp lỗi nào khi nâng cấp",
    "Bạn sẽ giao bài tập gì cho người mới học",
  ];
  for (const prompt of prompts) {
    for (const topic of topics) add(`${prompt} ${topic}?`, { topic, status: "PUBLISHED" });
  }
  return { accounts, posts };
}
