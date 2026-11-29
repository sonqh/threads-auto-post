import { Router } from "express";
import { ContentSuggestionError, ContentSuggestionService } from "../services/ContentSuggestionService.js";

export function contentRouter(service: ContentSuggestionService) {
  const router = Router();
  router.post("/suggestions", async (req, res) => {
    const { brief, language } = req.body ?? {};
    try {
      res.json(await service.generate({ brief, language }));
    } catch (error) {
      if (error instanceof ContentSuggestionError) {
        res.status(error.status).json({ error: error.message });
      } else {
        res.status(500).json({ error: "Could not generate a suggestion." });
      }
    }
  });
  return router;
}
