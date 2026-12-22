import { createRoot } from "react-dom/client";
import { AccountContextProvider } from "@/context/AccountContextProvider";
import { LiveProvider } from "@/live/LiveProvider";
import { Desk } from "./Desk";
import "../index.css";
import "../studio/studio.css";
import "./desk.css";

if (import.meta.env.MOCK_STUDIO) {
  createRoot(document.getElementById("root")!).render(<LiveProvider><AccountContextProvider><Desk /></AccountContextProvider></LiveProvider>);
}
