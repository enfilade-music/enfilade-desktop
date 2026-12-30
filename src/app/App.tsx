import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { type Album, EnfiladeClient, type Track } from "../api/client";
import { PlayerEngine, type PlayerState, type QueueTrack } from "../player/engine";

function formatTime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function toQueueTrack(t: Track): QueueTrack {
  return {
    id: t.id,
    title: t.title,
    artist: t.artists?.join(", ") || "Unknown Artist",
    durationMs: t.duration_ms,
    codec: t.files?.[0]?.codec,
  };
}

export function App() {
  const client = useMemo(
    () =>
      new EnfiladeClient(localStorage.getItem("enfilade_desktop_url") || "http://127.0.0.1:8080", (toks) => {
        if (toks.accessToken) {
          localStorage.setItem("enfilade_desktop_access", toks.accessToken);
          localStorage.setItem("enfilade_desktop_refresh", toks.refreshToken);
        } else {
          localStorage.removeItem("enfilade_desktop_access");
          localStorage.removeItem("enfilade_desktop_refresh");
        }
      }),
    [],
  );
  const engine = useMemo(() => new PlayerEngine(), []);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const activeTrackRef = useRef<string | null>(null);

  const [serverUrl, setServerUrl] = useState(() => localStorage.getItem("enfilade_desktop_url") || "http://127.0.0.1:8080");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authed, setAuthed] = useState(() => {
    const a = localStorage.getItem("enfilade_desktop_access") || "";
    const r = localStorage.getItem("enfilade_desktop_refresh") || "";
    if (a) {
      client.setTokens(a, r);
      return true;
    }
    return false;
  });

  const [albums, setAlbums] = useState<Album[]>([]);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [query, setQuery] = useState("");
  const [player, setPlayer] = useState<PlayerState>(() => engine.getState());
  const [tab, setTab] = useState<"albums" | "tracks">("albums");

  useEffect(() => {
    return engine.subscribe((state) => {
      setPlayer(state);
      const audio = audioRef.current;
      if (!audio) return;
      audio.volume = state.volume;
      const current = engine.getCurrentTrack();
      if (!current) {
        activeTrackRef.current = null;
        audio.pause();
        audio.removeAttribute("src");
        return;
      }
      if (state.status === "loading" && activeTrackRef.current !== current.id) {
        activeTrackRef.current = current.id;
        void (async () => {
          try {
            const { stream_token } = await client.issueStreamToken(current.id);
            if (activeTrackRef.current !== current.id) return;
            audio.src = client.streamUrl(current.id, stream_token);
            await audio.play();
            engine.setStatus("playing");
          } catch (err) {
            if (activeTrackRef.current !== current.id) return;
            engine.setStatus("error", err instanceof Error ? err.message : "Playback error");
          }
        })();
      } else if (state.status === "paused" && !audio.paused) {
        audio.pause();
      } else if (state.status === "playing" && audio.paused && activeTrackRef.current === current.id) {
        void audio.play().catch((err) => engine.setStatus("error", String(err)));
      }
    });
  }, [client, engine]);

  useEffect(() => {
    if (!authed) return;
    void (async () => {
      const [al, tr] = await Promise.all([client.listAlbums(), client.listTracks()]);
      setAlbums(al.items);
      setTracks(tr.items);
    })().catch(() => undefined);
  }, [authed, client]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError("");
    const url = serverUrl.trim().replace(/\/+$/, "");
    client.setBaseUrl(url);
    localStorage.setItem("enfilade_desktop_url", url);
    try {
      await client.login(username, password);
      setPassword("");
      setAuthed(true);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Connection failed");
    }
  };

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    if (!query.trim()) {
      setTracks((await client.listTracks()).items);
      return;
    }
    const res = await client.search(query.trim());
    setTracks(res.tracks);
    setTab("tracks");
  };

  if (!authed) {
    return (
      <div className="login-shell">
        <form className="login-card" onSubmit={handleLogin}>
          <h1>enfilade desktop</h1>
          <label>
            Server URL
            <input value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} required />
          </label>
          <label>
            Username
            <input value={username} onChange={(e) => setUsername(e.target.value)} required />
          </label>
          <label>
            Password
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          </label>
          {authError && <p className="error">{authError}</p>}
          <button type="submit">Connect</button>
        </form>
      </div>
    );
  }

  const current = engine.getCurrentTrack();

  return (
    <div className="shell">
      <audio
        ref={audioRef}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          engine.setProgress(el.currentTime * 1000, Number.isFinite(el.duration) ? el.duration * 1000 : undefined);
        }}
        onEnded={() => {
          if (current) void client.recordPlaybackEvent(current.id, current.durationMs, current.durationMs, true).catch(() => undefined);
          engine.next();
        }}
        onError={() => engine.setStatus("error", "Stream error")}
      />

      <aside className="sidebar">
        <div className="brand">enfilade</div>
        <button className={tab === "albums" ? "active" : ""} onClick={() => setTab("albums")}>Albums</button>
        <button className={tab === "tracks" ? "active" : ""} onClick={() => setTab("tracks")}>Tracks</button>
        <button className="ghost bottom" onClick={async () => { await client.logout().catch(() => undefined); engine.clearQueue(); setAuthed(false); }}>Sign out</button>
      </aside>

      <main className="main">
        <form className="search-bar" onSubmit={handleSearch}>
          <input placeholder="Search library..." value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="submit">Search</button>
        </form>

        {tab === "albums" ? (
          <div className="grid">
            {albums.map((al) => (
              <button
                key={al.id}
                className="card"
                onClick={async () => {
                  const detail = await client.getAlbum(al.id);
                  setTracks(detail.tracks);
                  setTab("tracks");
                }}
              >
                <strong>{al.title}</strong>
                <div className="muted">{al.artist_name || "Unknown"} · {al.track_count || 0} tracks</div>
              </button>
            ))}
          </div>
        ) : (
          <table className="tracks">
            <thead><tr><th>#</th><th>Title</th><th>Artist</th><th>Codec</th><th>Time</th></tr></thead>
            <tbody>
              {tracks.map((t, i) => (
                <tr key={t.id}>
                  <td>{t.track_number || i + 1}</td>
                  <td><button className="link" onClick={() => engine.playQueue(tracks.map(toQueueTrack), i)}>{t.title}</button></td>
                  <td className="muted">{t.artists?.join(", ") || "—"}</td>
                  <td className="muted">{t.files?.[0]?.codec?.toUpperCase() || "—"}</td>
                  <td className="muted">{formatTime(t.duration_ms)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </main>

      <footer className="player-bar">
        <div>
          <div className="np">{current ? current.title : "Nothing playing"}</div>
          {current && <div className="muted">{current.artist}{current.codec ? ` · ${current.codec.toUpperCase()}` : ""}</div>}
        </div>
        <div className="controls">
          <div className="buttons">
            <button className="ghost" onClick={() => engine.previous()}>Prev</button>
            <button onClick={() => current && engine.setStatus(player.status === "playing" ? "paused" : "playing")}>
              {player.status === "playing" ? "Pause" : "Play"}
            </button>
            <button className="ghost" onClick={() => engine.next()}>Next</button>
          </div>
          <div className="seek">
            <span className="muted">{formatTime(player.positionMs)}</span>
            <input
              type="range"
              min={0}
              max={Math.max(1, player.durationMs)}
              value={Math.min(player.positionMs, player.durationMs || 0)}
              onChange={(e) => {
                const ms = Number(e.target.value);
                if (audioRef.current) audioRef.current.currentTime = ms / 1000;
                engine.setProgress(ms);
              }}
            />
            <span className="muted">{formatTime(player.durationMs)}</span>
          </div>
        </div>
        <div className="vol">
          <input type="range" min={0} max={1} step={0.05} value={player.volume} onChange={(e) => engine.setVolume(Number(e.target.value))} />
        </div>
      </footer>
    </div>
  );
}
