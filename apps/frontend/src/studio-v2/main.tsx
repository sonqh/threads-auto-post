import { AccountContextProvider } from "@/context/AccountContextProvider";
import { LiveProvider } from "@/live/LiveProvider";
import { Desk } from "./Desk";
import "../studio/studio.css";
import "./desk.css";

export default function Studio() {
  return <LiveProvider><AccountContextProvider><Desk /></AccountContextProvider></LiveProvider>;
}
