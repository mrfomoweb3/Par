import type { Thought } from "@par/shared";
import { bandText } from "./format";

const KIND: Record<Thought["kind"], string> = {
  observe: "Market",
  score: "Score",
  route: "Route",
  llm: "Model",
  reflex: "Reflex",
  precheck: "Check",
  act: "Act",
  reflect: "Result",
  shadow: "Shadow",
  error: "Error",
};

export function ThoughtStream({ thoughts }: { thoughts: Thought[] }) {
  if (thoughts.length === 0) {
    return <p className="px-5 py-8 text-[14px] text-dim">The agent writes here as it works: what it saw, what it decided, and why.</p>;
  }
  return (
    <ol className="max-h-[560px] overflow-y-auto px-5 pb-4" aria-live="polite">
      {thoughts.map((t) => (
        <li key={t.id} className="grid grid-cols-[62px_1fr] gap-3 border-t border-line py-3 first:border-t-0">
          <span className={`pt-px text-[12px] ${t.band ? bandText[t.band] : t.kind === "error" ? "text-alarm" : "text-dim"}`}>{KIND[t.kind]}</span>
          <div>
            <p className="text-[14px] leading-[1.5] text-paper/90">{t.text}</p>
            <p className="tabular mt-0.5 text-[11px] text-dim">
              tick {t.tick} · {new Date(t.ts).toLocaleTimeString("en-US", { hour12: false })}
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}
