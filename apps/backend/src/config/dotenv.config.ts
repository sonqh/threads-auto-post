import dotenv from "dotenv";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export default {
  config: () => {
    // Try to load from backend root directory first
    const envPath = path.resolve(__dirname, "../../.env");
    const result = dotenv.config({ path: envPath });

    if (result.error) dotenv.config({ path: ".env" });
  },
};
