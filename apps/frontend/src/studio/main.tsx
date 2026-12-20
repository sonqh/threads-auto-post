import { createRoot } from "react-dom/client";
import { AccountContextProvider } from "@/context/AccountContextProvider";
import { Studio } from "./Studio";
import "../index.css";
import "./studio.css";

if (import.meta.env.MOCK_STUDIO) {
  createRoot(document.getElementById("root")!).render(<AccountContextProvider><Studio /></AccountContextProvider>);
}
