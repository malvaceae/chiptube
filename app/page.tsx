const TRACK_COLORS = [
  { id: "CH01", label: "CYAN", className: "bg-track-1" },
  { id: "CH02", label: "AMBER", className: "bg-track-2" },
  { id: "CH03", label: "CORAL", className: "bg-track-3" },
  { id: "CH04", label: "VIOLET", className: "bg-track-4" },
  { id: "CH05", label: "EMERALD", className: "bg-track-5" },
  { id: "CH06", label: "BLUE", className: "bg-track-6" },
  { id: "CH07", label: "ORANGE", className: "bg-track-7" },
  { id: "CH08", label: "LIME", className: "bg-track-8" },
] as const;

export default function HomePage() {
  return (
    <div className="space-y-6">
      <section className="rounded-panel border border-border bg-surface p-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex items-center rounded-control border border-border bg-elevated px-2 py-0.5 font-accent text-[11px] tracking-wider text-accent">
              SMF / SF2
            </span>
            <span className="font-mono text-xs text-text-muted">120.0 BPM / 00:00</span>
          </div>

          <div aria-hidden="true" className="flex items-center gap-1.5">
            {TRACK_COLORS.map((track) => (
              <span
                key={track.id}
                title={`${track.id} ${track.label}`}
                className={`h-2 w-5 rounded-[2px] ${track.className}`}
              />
            ))}
          </div>
        </div>

        <div className="mt-5 space-y-2">
          <h1 className="text-xl font-semibold tracking-tight text-text sm:text-2xl">
            Play, compose, and share MIDI tunes
          </h1>
          <p className="max-w-2xl text-sm leading-relaxed text-text-muted">
            ChipTube brings browser-based SoundFont playback, MIDI sharing, and a Web MIDI Studio
            into a single workspace.
          </p>
        </div>
      </section>

      <section aria-labelledby="tunes-heading" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 id="tunes-heading" className="text-sm font-semibold tracking-wide text-text">
            Latest Tunes
          </h2>
          <span className="font-mono text-xs text-text-muted">0 TUNES</span>
        </div>

        <div className="rounded-panel border border-border bg-surface px-6 py-12 text-center">
          <p className="font-accent text-xs tracking-wider text-text-muted">NO TUNES YET</p>
          <p className="mt-2 text-sm text-text">No published tunes yet.</p>
          <p className="mt-1 text-xs text-text-muted">
            Uploaded MIDI tracks will appear here once playback and publishing are connected.
          </p>
        </div>
      </section>
    </div>
  );
}
