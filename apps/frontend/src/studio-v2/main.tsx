import { createRoot } from "react-dom/client";
import { AccountContextProvider } from "@/context/AccountContextProvider";
import { Desk } from "./Desk";
import "../index.css";
import "../studio/studio.css";
import "./desk.css";

if (import.meta.env.MOCK_STUDIO) {
  createRoot(document.getElementById("root")!).render(<AccountContextProvider><Desk /></AccountContextProvider>);
}
