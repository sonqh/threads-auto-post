import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import ExcelJS from "exceljs";
import { ExcelService } from "../../src/services/ExcelService.js";
import { Post, PostStatus } from "../../src/models/Post.js";
import { testSetup } from "./setup.js";

describe("Excel import review", () => {
  beforeAll(() => testSetup.setup());
  beforeEach(() => testSetup.clearDatabase());
  afterAll(() => testSetup.teardown());

  // Covers: REQ-UX-003
  it("reviews normalized rows, detects repeats, and imports only the selected row as a draft", async () => {
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Danh Sách Bài Post");
    sheet.addRow([" NỘI DUNG BÀI POST ", "Loại bài viết", "Comment", "Trạng thái"]);
    sheet.addRow([{ richText: [{ text: "Bài mới" }] }, "TEXT", "Reply", "PUBLISHED"]);
    sheet.addRow(["Khác nội dung", "TEXT", "Reply"]);
    sheet.addRow(["Bài mới", "TEXT", "Reply"]);
    sheet.addRow(["", "TEXT"]);
    const file = Buffer.from(await workbook.xlsx.writeBuffer());
    const service = new ExcelService();

    const preview = await service.checkDuplicates(file);
    expect(preview.rows).toMatchObject([
      { row: 2, content: "Bài mới" },
      { row: 3, content: "Khác nội dung" },
      { row: 4, duplicateType: "EXACT" },
      { row: 5, error: "Content is required" },
    ]);
    expect(preview.rows[1].duplicateType).toBeUndefined();
    expect(await Post.countDocuments()).toBe(0);

    const result = await service.importExcel(file, [2]);
    expect(result.imported).toBe(1);
    expect(result.posts[0]).toMatchObject({ content: "Bài mới", comment: "Reply", status: PostStatus.DRAFT });
    expect(await Post.countDocuments()).toBe(1);
  });
});
