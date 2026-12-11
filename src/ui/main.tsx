import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import BoardApp from "./BoardApp";
import HostApp from "./HostApp";
import PlayerApp from "./PlayerApp";
import { routeView } from "./model";
import "./styles.css";
import "./fixes.css";

function App() {
  const view = routeView();
  if (view === "host") return <HostApp />;
  if (view === "board") return <BoardApp />;
  return <PlayerApp />;
}

const root = document.getElementById("root");
if (!root) throw new Error("ELEPHANT+ could not find its application root.");
createRoot(root).render(<StrictMode><App /></StrictMode>);
