import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  type Album,
  ApiError,
  EnfiladeClient,
  type Playlist,
  type ScanJob,
  type ServerInfo,
  type StorageLocation,
  type Track,
  type UserProfile,
} from "../api/client";
import { PlayerEngine, type PlayerState, type QueueTrack } from "../player/engine";
import { OfflineAudioCache } from "../player/offlineCache";
import { OfflineScrobbleQueue } from "../player/scrobbleQueue";

type SortMode = "artist" | "title" | "album";
type Tab = "albums" | "artists" | "tracks" | "playlists" | "admin";
type PlaySource =
  | { kind: "all_tracks" }
  | { kind: "album"; album: Album; artistName?: string }
  | { kind: "artist"; artistName: string }
  | { kind: "playlist"; playlist: Playlist };

function scrobbleThresholdMs(durationMs: number): number {
  if (durationMs <= 0) return 240_000;
  return Math.min(Math.floor(durationMs / 2), 240_000);
}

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
    artworkId: t.artwork_id,
  };
}

function shuffle<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function primaryArtist(t: Track): string {
  return t.artists?.[0]?.trim() || "Unknown Artist";
}

function artistSortKey(name: string): string {
  return name.trim().replace(/^(the|a)\s+/i, "").toLowerCase();
}

function artistSortBucket(key: string): number {
  const ch = key.charAt(0);
  if (ch >= "0" && ch <= "9") return 0;
  if (ch >= "a" && ch <= "z") return 1;
  return 2;
}

function compareArtistNames(a: string, b: string): number {
  const ka = artistSortKey(a);
  const kb = artistSortKey(b);
  const ba = artistSortBucket(ka);
  const bb = artistSortBucket(kb);
  if (ba !== bb) return ba - bb;
  return ka.localeCompare(kb);
}

function Artwork({
  client,
  artworkId,
  className = "art",
}: {
  client: EnfiladeClient;
  artworkId?: string;
  className?: string;
}) {
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    if (!artworkId) {
      setSrc(null);
      return;
    }
    void client.fetchArtworkObjectUrl(artworkId).then((url) => {
      if (active) setSrc(url);
    });
    return () => {
      active = false;
    };
  }, [client, artworkId]);

  if (!src) return <div className={`${className} art-placeholder`} aria-hidden="true">♪</div>;
  return <img src={src} alt="" className={className} />;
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
  const offlineCache = useMemo(() => new OfflineAudioCache(), []);
  const scrobbleQueue = useMemo(() => new OfflineScrobbleQueue(), []);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const preloadAudioRef = useRef<HTMLAudioElement | null>(null);
  const preloadedRef = useRef<{ trackId: string; url: string } | null>(null);
  const offlineBlobRef = useRef<string | null>(null);
  const activeTrackRef = useRef<string | null>(null);
  const scrobbledRef = useRef<string | null>(null);

  const [serverUrl, setServerUrl] = useState(() => localStorage.getItem("enfilade_desktop_url") || "http://127.0.0.1:8080");
  const [username, setUsername] = useState(() => localStorage.getItem("enfilade_desktop_user") || "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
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
  const [allTracks, setAllTracks] = useState<Track[]>([]);
  const [tracks, setTracks] = useState<Track[]>([]);
  const [loadingLibrary, setLoadingLibrary] = useState(false);
  const [query, setQuery] = useState("");
  const [searchActive, setSearchActive] = useState(false);
  const [player, setPlayer] = useState<PlayerState>(() => engine.getState());
  const [tab, setTab] = useState<Tab>("artists");
  const [selectedAlbum, setSelectedAlbum] = useState<Album | null>(null);
  const [selectedArtist, setSelectedArtist] = useState<string | null>(null);
  const viewFilterRef = useRef({ selectedAlbum: false, selectedArtist: false, searchActive: false });
  viewFilterRef.current = {
    selectedAlbum: Boolean(selectedAlbum),
    selectedArtist: Boolean(selectedArtist),
    searchActive,
  };
  const [sortMode, setSortMode] = useState<SortMode>("artist");
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [favoritePlaylistId, setFavoritePlaylistId] = useState<string | null>(null);
  const [favoriteTrackIds, setFavoriteTrackIds] = useState<Set<string>>(() => new Set());
  const [downloadedIds, setDownloadedIds] = useState<Set<string>>(() => new Set());
  const [downloadingIds, setDownloadingIds] = useState<Set<string>>(() => new Set());
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [selectedPlaylist, setSelectedPlaylist] = useState<Playlist | null>(null);
  const [pendingDeletePlaylist, setPendingDeletePlaylist] = useState<Playlist | null>(null);
  const [playSource, setPlaySource] = useState<PlaySource | null>(null);
  const [playlistStatus, setPlaylistStatus] = useState("");
  const [albumMenu, setAlbumMenu] = useState<{ album: Album; x: number; y: number } | null>(null);
  const [me, setMe] = useState<UserProfile | null>(null);
  const [serverInfo, setServerInfo] = useState<ServerInfo | null>(null);
  const [locations, setLocations] = useState<StorageLocation[]>([]);
  const [newLocName, setNewLocName] = useState("Main Library");
  const [newLocPath, setNewLocPath] = useState("");
  const [lastJob, setLastJob] = useState<ScanJob | null>(null);
  const [newUserName, setNewUserName] = useState("");
  const [newUserPass, setNewUserPass] = useState("");
  const [newUserRole, setNewUserRole] = useState<"member" | "admin">("member");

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
      if ((state.status === "loading" || (state.status === "playing" && !audio.src)) && activeTrackRef.current !== current.id) {
        activeTrackRef.current = current.id;
        void (async () => {
          try {
            if (offlineBlobRef.current) {
              URL.revokeObjectURL(offlineBlobRef.current);
              offlineBlobRef.current = null;
            }
            const cachedUrl = await offlineCache.getBlobUrl(current.id);
            if (activeTrackRef.current !== current.id) return;
            if (cachedUrl) {
              offlineBlobRef.current = cachedUrl;
              audio.src = cachedUrl;
            } else if (preloadedRef.current?.trackId === current.id) {
              audio.src = preloadedRef.current.url;
              preloadedRef.current = null;
            } else {
              const { stream_token } = await client.issueStreamToken(current.id);
              if (activeTrackRef.current !== current.id) return;
              audio.src = client.streamUrl(current.id, stream_token);
            }
            await audio.play();
            engine.setStatus("playing");
            const nextTrack = engine.getNextTrack();
            if (nextTrack && preloadedRef.current?.trackId !== nextTrack.id) {
              void client.issueStreamToken(nextTrack.id).then(({ stream_token }) => {
                if (activeTrackRef.current !== current.id) return;
                const nextUrl = client.streamUrl(nextTrack.id, stream_token);
                preloadedRef.current = { trackId: nextTrack.id, url: nextUrl };
                if (preloadAudioRef.current) {
                  preloadAudioRef.current.src = nextUrl;
                  preloadAudioRef.current.load();
                }
              }).catch(() => undefined);
            }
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
    void offlineCache.listDownloadedIds().then(setDownloadedIds).catch(() => undefined);
  }, [offlineCache]);

  const recordOrQueuePlaybackEvent = (trackId: string, playedMs: number, positionMs: number, completed: boolean) => {
    const startedAt = new Date().toISOString();
    void client.recordPlaybackEvent(trackId, playedMs, positionMs, completed, startedAt).catch(() => {
      scrobbleQueue.enqueue({
        track_id: trackId,
        played_ms: Math.round(playedMs),
        position_ms: Math.round(positionMs),
        completed,
        started_at: startedAt,
      });
    });
  };

  useEffect(() => {
    if (!authed) return;
    const flush = () => {
      void scrobbleQueue.flush((ev) =>
        client.recordPlaybackEvent(ev.track_id, ev.played_ms, ev.position_ms, ev.completed, ev.started_at).then(() => undefined),
      );
    };
    flush();
    window.addEventListener("online", flush);
    return () => window.removeEventListener("online", flush);
  }, [authed, client, scrobbleQueue]);

  const handleToggleDownload = async (trackId: string) => {
    if (downloadingIds.has(trackId)) return;
    if (downloadedIds.has(trackId)) {
      await offlineCache.delete(trackId);
      setDownloadedIds(await offlineCache.listDownloadedIds());
      return;
    }
    setDownloadingIds((prev) => new Set(prev).add(trackId));
    try {
      const { stream_token } = await client.issueStreamToken(trackId);
      const resp = await fetch(client.streamUrl(trackId, stream_token));
      if (!resp.ok) throw new Error(`Download failed (${resp.status})`);
      await offlineCache.save(trackId, resp);
      setDownloadedIds(await offlineCache.listDownloadedIds());
    } catch (err) {
      engine.setStatus("error", err instanceof Error ? err.message : "Download failed");
    } finally {
      setDownloadingIds((prev) => {
        const next = new Set(prev);
        next.delete(trackId);
        return next;
      });
    }
  };

  const refreshLibrary = useCallback(async (showSpinner = false) => {
    if (showSpinner) setLoadingLibrary(true);
    try {
      // Load user profile & admin metadata in parallel so the Admin tab appears immediately
      // and is not blocked by catalog/favorites loading.
      void Promise.all([
        client.getMe().catch(() => null),
        client.getServerInfo().catch(() => null),
        client.listStorageLocations().catch(() => ({ items: [] })),
      ]).then(([profile, info, locs]) => {
        if (profile) setMe(profile);
        if (info) setServerInfo(info);
        setLocations(locs.items);
      });

      const [al, tr, pl] = await Promise.all([client.listAllAlbums(), client.listAllTracks(), client.listPlaylists()]);
      let fav = pl.items.find((p) => p.name.toLowerCase() === "favorites");
      let finalPlaylists = pl.items;
      if (!fav) {
        fav = await client.createPlaylist("Favorites");
        finalPlaylists = (await client.listPlaylists()).items;
      }
      finalPlaylists = [...finalPlaylists].sort((a, b) => {
        const af = a.name.toLowerCase() === "favorites" ? 0 : 1;
        const bf = b.name.toLowerCase() === "favorites" ? 0 : 1;
        return af !== bf ? af - bf : a.name.localeCompare(b.name);
      });
      const favDetail = await client.getPlaylist(fav.id);
      setAlbums(al);
      setAllTracks(tr);
      setTracks((prev) => {
        const f = viewFilterRef.current;
        return f.selectedAlbum || f.selectedArtist || f.searchActive ? prev : tr;
      });
      setPlaylists(finalPlaylists);
      setFavoritePlaylistId(fav.id);
      setFavoriteTrackIds(new Set((favDetail.items || []).map((i) => i.track_id)));
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        client.clearTokens();
        localStorage.removeItem("enfilade_desktop_access");
        localStorage.removeItem("enfilade_desktop_refresh");
        setMe(null);
        setAuthError("Session expired. Please sign in again.");
        setAuthed(false);
        return;
      }
      // Keep current cached state on transient refresh failure, but surface error on manual/initial load.
      if (showSpinner) {
        setPlaylistStatus(err instanceof Error ? `Library sync failed: ${err.message}` : "Library sync failed");
      }
    } finally {
      if (showSpinner) setLoadingLibrary(false);
    }
  }, [client]);

  useEffect(() => {
    if (!authed) return;
    void refreshLibrary(true);
    const interval = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void refreshLibrary(false);
      }
    }, 30_000);
    const onFocus = () => {
      void refreshLibrary(false);
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", onFocus);
    };
  }, [authed, refreshLibrary]);

  const sortedAlbums = useMemo(() => {
    const copy = [...albums];
    copy.sort((a, b) => {
      if (sortMode === "artist") {
        const c = compareArtistNames(a.artist_name || "Unknown Artist", b.artist_name || "Unknown Artist");
        if (c !== 0) return c;
      }
      return a.title.localeCompare(b.title);
    });
    return copy;
  }, [albums, sortMode]);

  const artistsSummary = useMemo(() => {
    const map = new Map<string, { name: string; trackCount: number; albums: Set<string>; artworkId?: string }>();
    for (const t of allTracks) {
      const name = primaryArtist(t);
      const entry = map.get(name) || { name, trackCount: 0, albums: new Set<string>(), artworkId: t.artwork_id };
      entry.trackCount += 1;
      if (t.album_title) entry.albums.add(t.album_title);
      if (!entry.artworkId && t.artwork_id) entry.artworkId = t.artwork_id;
      map.set(name, entry);
    }
    return Array.from(map.values()).sort((a, b) => compareArtistNames(a.name, b.name));
  }, [allTracks]);

  const artistAlbums = useMemo(() => {
    if (!selectedArtist) return [];
    const byArtistTracks = allTracks.filter((t) => primaryArtist(t) === selectedArtist);
    const albumTitles = new Set(byArtistTracks.map((t) => t.album_title).filter(Boolean));
    return albums
      .filter((al) => (al.artist_name || "").trim() === selectedArtist || (albumTitles.has(al.title) && byArtistTracks.some((t) => t.album_title === al.title)))
      .sort((a, b) => a.title.localeCompare(b.title));
  }, [selectedArtist, albums, allTracks]);

  const displayedTracks = useMemo(() => {
    const copy = [...tracks];
    if (selectedAlbum) {
      copy.sort((a, b) => (a.track_number || 0) - (b.track_number || 0) || a.title.localeCompare(b.title));
      return copy;
    }
    copy.sort((a, b) => {
      if (sortMode === "artist") {
        const ac = compareArtistNames(primaryArtist(a), primaryArtist(b));
        if (ac !== 0) return ac;
        const alc = (a.album_title || "").localeCompare(b.album_title || "");
        if (alc !== 0) return alc;
        return (a.track_number || 0) - (b.track_number || 0) || a.title.localeCompare(b.title);
      }
      if (sortMode === "album") {
        const alc = (a.album_title || "").localeCompare(b.album_title || "");
        if (alc !== 0) return alc;
        return (a.track_number || 0) - (b.track_number || 0) || a.title.localeCompare(b.title);
      }
      return a.title.localeCompare(b.title);
    });
    return copy;
  }, [tracks, sortMode, selectedAlbum]);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError("");
    const url = serverUrl.trim().replace(/\/+$/, "");
    client.setBaseUrl(url);
    localStorage.setItem("enfilade_desktop_url", url);
    localStorage.setItem("enfilade_desktop_user", username.trim());
    try {
      await client.login(username.trim(), password);
      setPassword("");
      setAuthed(true);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Connection failed");
    }
  };

  const resetToAllTracks = () => {
    setSelectedAlbum(null);
    setSelectedArtist(null);
    setSearchActive(false);
    setQuery("");
    setTracks(allTracks);
  };

  const handleTabClick = (next: Tab) => {
    setTab(next);
    setSelectedAlbum(null);
    setSelectedArtist(null);
    setSelectedPlaylist(null);
    if (next === "tracks") {
      setSearchActive(false);
      setTracks(allTracks);
    }
  };

  const handleCreatePlaylist = async (e: FormEvent) => {
    e.preventDefault();
    const name = newPlaylistName.trim();
    if (!name) return;
    await client.createPlaylist(name);
    setNewPlaylistName("");
    const refreshed = await client.listPlaylists();
    setPlaylists(refreshed.items);
    setPlaylistStatus(`Created playlist "${name}"`);
  };

  const handleToggleFavorite = async (trackId: string) => {
    const wasFav = favoriteTrackIds.has(trackId);
    setFavoriteTrackIds((prev) => {
      const next = new Set(prev);
      if (wasFav) next.delete(trackId);
      else next.add(trackId);
      return next;
    });
    const favId =
      favoritePlaylistId ||
      playlists.find((p) => p.name.toLowerCase() === "favorites")?.id ||
      (await client.createPlaylist("Favorites")).id;
    const pl = await client.getPlaylist(favId);
    const ids = (pl.items || []).map((i) => i.track_id);
    const nextIds = wasFav ? ids.filter((id) => id !== trackId) : ids.includes(trackId) ? ids : [...ids, trackId];
    const updated = await client.replacePlaylistItems(favId, nextIds);
    setFavoritePlaylistId(favId);
    setFavoriteTrackIds(new Set(nextIds));
    if (selectedPlaylist?.id === favId) setSelectedPlaylist(updated);
    const list = (await client.listPlaylists()).items.sort((a, b) => {
      const af = a.name.toLowerCase() === "favorites" ? 0 : 1;
      const bf = b.name.toLowerCase() === "favorites" ? 0 : 1;
      return af !== bf ? af - bf : a.name.localeCompare(b.name);
    });
    setPlaylists(list);
  };

  const handleAddToPlaylist = async (playlistId: string, trackId: string) => {
    const pl = await client.getPlaylist(playlistId);
    const ids = (pl.items || []).map((i) => i.track_id);
    if (!ids.includes(trackId)) {
      const updated = await client.replacePlaylistItems(playlistId, [...ids, trackId]);
      if (selectedPlaylist?.id === playlistId) setSelectedPlaylist(updated);
      setPlaylists((await client.listPlaylists()).items);
      setPlaylistStatus(`Added to "${pl.name}"`);
    } else {
      setPlaylistStatus(`Already in "${pl.name}"`);
    }
  };

  const selectedPlaylistTracks = useMemo(() => {
    if (!selectedPlaylist?.items) return [];
    const byId = new Map(allTracks.map((t) => [t.id, t]));
    return selectedPlaylist.items.map((item) => byId.get(item.track_id)).filter((t): t is Track => Boolean(t));
  }, [selectedPlaylist, allTracks]);

  const handleSearch = async (e: FormEvent) => {
    e.preventDefault();
    const q = query.trim();
    setSelectedAlbum(null);
    setSelectedArtist(null);
    if (!q) {
      setSearchActive(false);
      setTracks(allTracks);
      return;
    }
    const res = await client.search(q);
    setSearchActive(true);
    setTracks(res.tracks);
    setTab("tracks");
  };

  const pollScanJob = async (initial: ScanJob): Promise<ScanJob> => {
    let job = initial;
    setLastJob(job);
    while (job.status === "running") {
      setPlaylistStatus(`Scanning... ${job.files_scanned} (+${job.files_added} / skipped ${job.files_skipped})`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      job = await client.getScanJob(job.id);
      setLastJob(job);
    }
    return job;
  };

  const handleAddLocation = async (e: FormEvent) => {
    e.preventDefault();
    if (!newLocName.trim() || !newLocPath.trim()) return;
    try {
      const loc = await client.createLocalStorageLocation(newLocName.trim(), newLocPath.trim());
      setNewLocPath("");
      const initial = await client.scanStorageLocation(loc.id);
      const job = await pollScanJob(initial);
      setPlaylistStatus(`Scan ${job.status}: +${job.files_added} / skipped ${job.files_skipped}`);
      await refreshLibrary(false);
    } catch (err) {
      setPlaylistStatus(err instanceof Error ? err.message : "Failed to add storage location");
    }
  };

  const handleScanLocation = async (id: string) => {
    try {
      setPlaylistStatus("Starting scan...");
      const initial = await client.scanStorageLocation(id);
      const job = await pollScanJob(initial);
      setPlaylistStatus(`Scan ${job.status}: +${job.files_added} / skipped ${job.files_skipped}`);
      await refreshLibrary(false);
    } catch (err) {
      setPlaylistStatus(err instanceof Error ? err.message : "Scan failed");
    }
  };

  const handleCreateUser = async (e: FormEvent) => {
    e.preventDefault();
    if (!newUserName.trim() || newUserPass.length < 8) {
      setPlaylistStatus("Username required and password must be at least 8 characters.");
      return;
    }
    try {
      const u = await client.createUser(newUserName.trim(), newUserPass, newUserRole);
      setNewUserName("");
      setNewUserPass("");
      setPlaylistStatus(`Created user "${u.username}" (${u.role})`);
    } catch (err) {
      setPlaylistStatus(err instanceof Error ? err.message : "Failed to create user");
    }
  };

  const handleFetchArtwork = async (album: Album) => {
    setPlaylistStatus(`Fetching artwork for "${album.title}"...`);
    try {
      await client.fetchAlbumArtwork(album.id);
      await refreshLibrary(false);
      setPlaylistStatus(`Artwork updated for "${album.title}"`);
    } catch (err) {
      setPlaylistStatus(err instanceof Error ? err.message : "Artwork fetch failed");
    }
  };

  const handleShuffleAll = () => {
    if (allTracks.length === 0) return;
    setPlaySource({ kind: "all_tracks" });
    engine.playQueue(shuffle(allTracks).map(toQueueTrack), 0);
  };

  const handleShuffleTracks = (list: Track[], source?: PlaySource) => {
    if (list.length === 0) return;
    if (source) setPlaySource(source);
    engine.playQueue(shuffle(list).map(toQueueTrack), 0);
  };

  const openArtist = (name: string) => {
    const byArtist = allTracks.filter((t) => primaryArtist(t) === name);
    setSelectedArtist(name);
    setSelectedAlbum(null);
    setSelectedPlaylist(null);
    setSearchActive(false);
    setTracks(byArtist);
    setTab("tracks");
  };

  const openAlbumByTrack = async (track: Track) => {
    const artistName = primaryArtist(track);
    const match =
      albums.find((a) => a.title === track.album_title && (!a.artist_name || a.artist_name === artistName)) ||
      albums.find((a) => a.title === track.album_title);
    if (!match) return;
    const detail = await client.getAlbum(match.id);
    setSelectedArtist(null);
    setSelectedAlbum(detail.album || match);
    setSelectedPlaylist(null);
    setSearchActive(false);
    setTracks(detail.tracks);
    setTab("tracks");
  };

  const openPlaySource = async () => {
    if (!playSource) return;
    if (playSource.kind === "album") {
      const detail = await client.getAlbum(playSource.album.id);
      setSelectedArtist(playSource.artistName || null);
      setSelectedAlbum(detail.album || playSource.album);
      setSelectedPlaylist(null);
      setSearchActive(false);
      setTracks(detail.tracks);
      setTab("tracks");
    } else if (playSource.kind === "artist") {
      openArtist(playSource.artistName);
    } else if (playSource.kind === "playlist") {
      const detail = await client.getPlaylist(playSource.playlist.id);
      setSelectedAlbum(null);
      setSelectedArtist(null);
      setSelectedPlaylist(detail);
      setTab("playlists");
    } else {
      setSelectedAlbum(null);
      setSelectedArtist(null);
      setSelectedPlaylist(null);
      setSearchActive(false);
      setTracks(allTracks);
      setTab("tracks");
    }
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
            <div className="password-row">
              <input
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button type="button" className="ghost" onClick={() => setShowPassword((v) => !v)}>
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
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
      <audio ref={preloadAudioRef} preload="auto" style={{ display: "none" }} />
      <audio
        ref={audioRef}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          const posMs = el.currentTime * 1000;
          const durMs = Number.isFinite(el.duration) ? el.duration * 1000 : undefined;
          engine.setProgress(posMs, durMs);
          if (current && scrobbledRef.current !== current.id) {
            const effectiveDur = durMs || current.durationMs;
            if (posMs >= scrobbleThresholdMs(effectiveDur)) {
              scrobbledRef.current = current.id;
              recordOrQueuePlaybackEvent(current.id, posMs, posMs, false);
            }
          }
        }}
        onEnded={() => {
          if (current) {
            scrobbledRef.current = null;
            recordOrQueuePlaybackEvent(current.id, current.durationMs, current.durationMs, true);
          }
          const repeatOne = player.repeatMode === "one";
          engine.next(true);
          if (repeatOne && audioRef.current) {
            audioRef.current.currentTime = 0;
            void audioRef.current.play().then(() => engine.setStatus("playing")).catch(() => undefined);
          }
        }}
        onError={(e) => {
          const mediaErr = e.currentTarget.error;
          engine.setStatus("error", mediaErr ? `Stream error (code ${mediaErr.code})` : "Stream error");
        }}
      />

      <aside className="sidebar">
        <div className="brand">enfilade</div>
        <button className={tab === "artists" && !selectedArtist ? "active" : ""} onClick={() => handleTabClick("artists")}>
          Artists <span className="count">{artistsSummary.length}</span>
        </button>
        <button className={tab === "albums" && !selectedAlbum ? "active" : ""} onClick={() => handleTabClick("albums")}>
          Albums <span className="count">{albums.length}</span>
        </button>
        <button className={tab === "tracks" && !selectedAlbum && !selectedArtist && !searchActive ? "active" : ""} onClick={() => handleTabClick("tracks")}>
          Tracks <span className="count">{allTracks.length}</span>
        </button>
        <button className={tab === "playlists" ? "active" : ""} onClick={() => handleTabClick("playlists")}>
          Playlists <span className="count">{playlists.length}</span>
        </button>
        {me?.role === "admin" && (
          <button className={tab === "admin" ? "active" : ""} onClick={() => handleTabClick("admin")}>
            Admin
          </button>
        )}
        <button className="shuffle-btn" disabled={allTracks.length === 0} onClick={handleShuffleAll}>
          Shuffle All
        </button>
        <button className="ghost" disabled={loadingLibrary} onClick={() => void refreshLibrary(true)}>
          {loadingLibrary ? "Syncing..." : "Refresh"}
        </button>
        <button
          className="ghost bottom"
          onClick={async () => {
            await client.logout().catch(() => undefined);
            engine.clearQueue();
            setAuthed(false);
          }}
        >
          Sign out
        </button>
      </aside>

      <main className="main">
        <form className="search-bar" onSubmit={handleSearch}>
          <input placeholder="Search library..." value={query} onChange={(e) => setQuery(e.target.value)} />
          <button type="submit">Search</button>
          {searchActive && (
            <button type="button" className="ghost" onClick={resetToAllTracks}>
              Clear
            </button>
          )}
        </form>
        {playlistStatus && (
          <div className="banner" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 12, padding: "8px 12px", background: "var(--surface)", border: "1px solid var(--border)", borderRadius: 6 }}>
            <span className="muted">{playlistStatus}</span>
            <button type="button" className="link" onClick={() => setPlaylistStatus("")}>×</button>
          </div>
        )}

        <div className="toolbar">
          <div className="toolbar-left">
            {selectedAlbum && (
              <>
                <button
                  className="ghost"
                  onClick={() => {
                    if (selectedArtist) {
                      const byArtist = allTracks.filter((t) => primaryArtist(t) === selectedArtist);
                      setSelectedAlbum(null);
                      setTracks(byArtist);
                      setTab("tracks");
                    } else {
                      setSelectedAlbum(null);
                      setTab("albums");
                    }
                  }}
                >
                  ← {selectedArtist || "Albums"}
                </button>
                <Artwork client={client} artworkId={selectedAlbum.artwork_id} className="art-sm" />
                <div>
                  <strong title={selectedAlbum.title}>{selectedAlbum.title}</strong>
                  <div className="muted" title={selectedAlbum.artist_name || "Unknown Artist"}>{selectedAlbum.artist_name || "Unknown Artist"} · {displayedTracks.length} tracks</div>
                </div>
                <button onClick={() => { setPlaySource({ kind: "album", album: selectedAlbum, artistName: selectedArtist || undefined }); engine.playQueue(displayedTracks.map(toQueueTrack), 0); }}>Play</button>
                <button className="ghost" onClick={() => handleShuffleTracks(displayedTracks, { kind: "album", album: selectedAlbum, artistName: selectedArtist || undefined })}>Shuffle Album</button>
              </>
            )}
            {selectedArtist && !selectedAlbum && (
              <>
                <button
                  className="ghost"
                  onClick={() => {
                    setSelectedArtist(null);
                    setTab("artists");
                  }}
                >
                  ← Artists
                </button>
                <div>
                  <strong title={selectedArtist}>{selectedArtist}</strong>
                  <div className="muted">
                    {artistAlbums.length > 0 ? `${artistAlbums.length} albums · ` : ""}{displayedTracks.length} tracks
                  </div>
                </div>
                <button onClick={() => { setPlaySource({ kind: "artist", artistName: selectedArtist }); engine.playQueue(displayedTracks.map(toQueueTrack), 0); }}>Play</button>
                <button className="ghost" onClick={() => handleShuffleTracks(displayedTracks, { kind: "artist", artistName: selectedArtist })}>Shuffle Artist</button>
              </>
            )}
            {!selectedAlbum && !selectedArtist && (
              <span className="muted">
                {loadingLibrary
                  ? "Loading library..."
                  : searchActive
                    ? `Search results (${displayedTracks.length})`
                    : tab === "albums"
                      ? `${sortedAlbums.length} albums`
                      : tab === "artists"
                        ? `${artistsSummary.length} artists`
                        : `${displayedTracks.length} tracks`}
              </span>
            )}
          </div>
          {!selectedAlbum && tab !== "artists" && (
            <div className="sort-group" role="group" aria-label="Sort by">
              <span className="muted">Sort:</span>
              <button className={sortMode === "artist" ? "chip active" : "chip"} onClick={() => setSortMode("artist")}>Artist</button>
              <button className={sortMode === "title" ? "chip active" : "chip"} onClick={() => setSortMode("title")}>Title</button>
              {tab === "tracks" && (
                <button className={sortMode === "album" ? "chip active" : "chip"} onClick={() => setSortMode("album")}>Album</button>
              )}
            </div>
          )}
        </div>

        {tab === "albums" && (
          <div className="grid">
            {sortedAlbums.map((al) => (
              <button
                key={al.id}
                className="card"
                title={al.title}
                onContextMenu={(e) => {
                  e.preventDefault();
                  setAlbumMenu({ album: al, x: e.clientX, y: e.clientY });
                }}
                onClick={async () => {
                  const detail = await client.getAlbum(al.id);
                  setSelectedAlbum(detail.album || al);
                  setSelectedArtist(null);
                  setSearchActive(false);
                  setTracks(detail.tracks);
                  setTab("tracks");
                }}
              >
                <Artwork client={client} artworkId={al.artwork_id} className="art-card" />
                <strong title={al.title}>{al.title}</strong>
                <div className="muted" title={al.artist_name || "Unknown"}>{al.artist_name || "Unknown"} · {al.track_count || 0} tracks</div>
              </button>
            ))}
          </div>
        )}

        {tab === "artists" && (
          <div className="grid">
            {artistsSummary.map((ar) => (
              <button
                key={ar.name}
                className="card"
                onClick={() => {
                  const byArtist = allTracks.filter((t) => primaryArtist(t) === ar.name);
                  setSelectedArtist(ar.name);
                  setSelectedAlbum(null);
                  setSearchActive(false);
                  setTracks(byArtist);
                  setTab("tracks");
                }}
              >
                <Artwork client={client} artworkId={ar.artworkId} className="art-card" />
                <strong title={ar.name}>{ar.name}</strong>
                <div className="muted">{ar.albums.size} albums · {ar.trackCount} tracks</div>
              </button>
            ))}
          </div>
        )}

        {tab === "tracks" && selectedArtist && !selectedAlbum && artistAlbums.length > 1 && (
          <div style={{ marginBottom: 20 }}>
            <div className="muted" style={{ marginBottom: 8 }}>Albums</div>
            <div className="grid">
              {artistAlbums.map((al) => (
                <button
                  key={al.id}
                  className="card"
                  title={al.title}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    setAlbumMenu({ album: al, x: e.clientX, y: e.clientY });
                  }}
                  onClick={async () => {
                    const detail = await client.getAlbum(al.id);
                    setSelectedAlbum(detail.album || al);
                    setSearchActive(false);
                    setTracks(detail.tracks);
                    setTab("tracks");
                  }}
                >
                  <Artwork client={client} artworkId={al.artwork_id} className="art-card" />
                  <strong>{al.title}</strong>
                  <div className="muted">{al.track_count || 0} tracks</div>
                </button>
              ))}
            </div>
          </div>
        )}

        {tab === "admin" && me?.role === "admin" && (
          <section style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div className="card">
              <strong>Server Status</strong>
              <div className="muted">
                {serverInfo ? `${serverInfo.name} v${serverInfo.version}` : "Unavailable"}
              </div>
              {serverInfo && (
                <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 6 }}>
                  {Object.entries(serverInfo.features).map(([k, v]) => (
                    <span key={k} className={v ? "chip active" : "chip"}>
                      {k}: {v ? "on" : "off"}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div>
              <h3 style={{ margin: "0 0 8px" }}>Storage & Scanning</h3>
              <form className="search-bar" onSubmit={handleAddLocation}>
                <input placeholder="Name" value={newLocName} onChange={(e) => setNewLocName(e.target.value)} />
                <input placeholder="/music/path" value={newLocPath} onChange={(e) => setNewLocPath(e.target.value)} />
                <button type="submit">Add & Scan</button>
              </form>
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {locations.map((loc) => (
                  <div key={loc.id} className="card" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                    <div>
                      <strong>{loc.name}</strong>
                      <div className="muted">{loc.provider_type} · {loc.health_status}</div>
                    </div>
                    <div style={{ display: "flex", gap: 8 }}>
                      <button
                        className="ghost"
                        onClick={async () => {
                          try {
                            await client.testStorageLocation(loc.id);
                            setPlaylistStatus(`"${loc.name}" probe OK`);
                          } catch (err) {
                            setPlaylistStatus(err instanceof Error ? err.message : "Probe failed");
                          }
                        }}
                      >
                        Test
                      </button>
                      <button onClick={() => void handleScanLocation(loc.id)}>Rescan</button>
                    </div>
                  </div>
                ))}
              </div>
              {lastJob && (
                <div className="card" style={{ marginTop: 10 }}>
                  <strong>Last Scan ({lastJob.status})</strong>
                  <div className="muted">
                    scanned {lastJob.files_scanned} · added {lastJob.files_added} · skipped {lastJob.files_skipped} · missing {lastJob.files_missing}
                  </div>
                  {lastJob.unsupported_files && lastJob.unsupported_files.length > 0 && (
                    <ul className="muted" style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                      {lastJob.unsupported_files.map((u) => (
                        <li key={u.object_key}>{u.object_key} — {u.reason}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <div>
              <h3 style={{ margin: "0 0 8px" }}>Create User</h3>
              <form className="search-bar" onSubmit={handleCreateUser}>
                <input placeholder="Username" value={newUserName} onChange={(e) => setNewUserName(e.target.value)} required />
                <input type="password" placeholder="Password (min 8 chars)" value={newUserPass} onChange={(e) => setNewUserPass(e.target.value)} required />
                <select value={newUserRole} onChange={(e) => setNewUserRole(e.target.value as "member" | "admin")}>
                  <option value="member">member</option>
                  <option value="admin">admin</option>
                </select>
                <button type="submit">Create User</button>
              </form>
            </div>
          </section>
        )}

        {tab === "playlists" && !selectedPlaylist && (
          <section>
            <form className="search-bar" onSubmit={handleCreatePlaylist}>
              <input placeholder="New playlist name..." value={newPlaylistName} onChange={(e) => setNewPlaylistName(e.target.value)} />
              <button type="submit">Create Playlist</button>
            </form>
            {playlistStatus && <p className="muted">{playlistStatus}</p>}
            <div className="grid">
              {playlists.map((pl) => (
                <div key={pl.id} className="card">
                  <button
                    className="link"
                    onClick={async () => setSelectedPlaylist(await client.getPlaylist(pl.id))}
                  >
                    <strong>{pl.name}</strong>
                    <div className="muted">{pl.item_count} tracks</div>
                  </button>
                  {pl.name.toLowerCase() !== "favorites" && (
                    <button
                      className="ghost"
                      style={{ marginTop: 8, alignSelf: "flex-start" }}
                      onClick={() => setPendingDeletePlaylist(pl)}
                    >
                      Delete
                    </button>
                  )}
                </div>
              ))}
              {playlists.length === 0 && <p className="muted">No playlists yet. Create one above.</p>}
            </div>
          </section>
        )}

        {tab === "playlists" && selectedPlaylist && (
          <section>
            <div className="toolbar">
              <div className="toolbar-left">
                <button className="ghost" onClick={() => setSelectedPlaylist(null)}>← Playlists</button>
                <div>
                  <strong>{selectedPlaylist.name}</strong>
                  <div className="muted">{selectedPlaylistTracks.length} tracks</div>
                </div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button disabled={selectedPlaylistTracks.length === 0} onClick={() => { setPlaySource({ kind: "playlist", playlist: selectedPlaylist }); engine.playQueue(selectedPlaylistTracks.map(toQueueTrack), 0); }}>
                  Play
                </button>
                <button className="ghost" disabled={selectedPlaylistTracks.length === 0} onClick={() => handleShuffleTracks(selectedPlaylistTracks, { kind: "playlist", playlist: selectedPlaylist })}>
                  Shuffle Playlist
                </button>
              </div>
            </div>
            <table className="tracks">
              <thead>
                <tr><th>#</th><th>Title</th><th>Artist</th><th>Time</th><th /></tr>
              </thead>
              <tbody>
                {selectedPlaylistTracks.map((t, i) => (
                  <tr key={`${t.id}-${i}`} className={current?.id === t.id ? "playing-row" : ""}>
                    <td>{i + 1}</td>
                    <td><button className="link" onClick={() => { setPlaySource({ kind: "playlist", playlist: selectedPlaylist }); engine.playQueue(selectedPlaylistTracks.map(toQueueTrack), i); }}>{t.title}</button></td>
                    <td className="muted">{t.artists?.join(", ") || "—"}</td>
                    <td className="muted">{formatTime(t.duration_ms)}</td>
                    <td>
                      <button
                        className="ghost"
                        onClick={async () => {
                          const nextIds = (selectedPlaylist.items || []).filter((_, idx) => idx !== i).map((item) => item.track_id);
                          const updated = await client.replacePlaylistItems(selectedPlaylist.id, nextIds);
                          setSelectedPlaylist(updated);
                          setPlaylists((await client.listPlaylists()).items);
                        }}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        {tab === "tracks" && (
          <table className="tracks">
            <thead>
              <tr><th>#</th><th>Title</th><th>Artist</th><th>Album</th><th>Codec</th><th>Time</th><th /></tr>
            </thead>
            <tbody>
              {displayedTracks.map((t, i) => (
                <tr key={t.id} className={current?.id === t.id ? "playing-row" : ""}>
                  <td>{selectedAlbum ? t.track_number || i + 1 : i + 1}</td>
                  <td>
                    <button
                      className="link"
                      title={t.title}
                      onClick={() => {
                        if (selectedAlbum) {
                          setPlaySource({ kind: "album", album: selectedAlbum, artistName: selectedArtist || undefined });
                        } else if (selectedArtist) {
                          setPlaySource({ kind: "artist", artistName: selectedArtist });
                        } else {
                          setPlaySource({ kind: "all_tracks" });
                        }
                        engine.playQueue(displayedTracks.map(toQueueTrack), i);
                      }}
                    >
                      {t.title}
                    </button>
                  </td>
                  <td className="muted" title={t.artists?.join(", ") || ""}>
                    {t.artists?.[0] ? (
                      <button className="link muted" title={t.artists.join(", ")} onClick={() => openArtist(primaryArtist(t))}>
                        {t.artists.join(", ")}
                      </button>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="muted" title={t.album_title || ""}>
                    {t.album_title ? (
                      <button className="link muted" title={t.album_title} onClick={() => void openAlbumByTrack(t)}>
                        {t.album_title}
                      </button>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="muted">{t.files?.[0]?.codec?.toUpperCase() || "—"}</td>
                  <td className="muted">{formatTime(t.duration_ms)}</td>
                  <td>
                    <button className="ghost" onClick={() => void handleToggleFavorite(t.id)} aria-label="Toggle favorite">
                      {favoriteTrackIds.has(t.id) ? "♥" : "♡"}
                    </button>
                    {playlists.length > 0 && (
                      <select
                        defaultValue=""
                        aria-label="Add to playlist"
                        onChange={(e) => {
                          const pid = e.target.value;
                          e.target.value = "";
                          if (pid) void handleAddToPlaylist(pid, t.id);
                        }}
                      >
                        <option value="">+ Playlist</option>
                        {playlists.map((pl) => (
                          <option key={pl.id} value={pl.id}>{pl.name}</option>
                        ))}
                      </select>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </main>

      <footer className="player-bar">
        <div className="np-wrap">
          <Artwork client={client} artworkId={current?.artworkId} className="art-sm" />
          <div className="np-text">
            {current ? (
              <>
                <button className="link np" title={current.title} onClick={() => void openPlaySource()}>
                  {current.title}
                </button>
                <button
                  className="link muted"
                  title={`${current.artist}${current.codec ? ` · ${current.codec.toUpperCase()}` : ""}`}
                  onClick={() => {
                    const firstArtist = current.artist.split(",")[0].trim() || "Unknown Artist";
                    openArtist(firstArtist);
                  }}
                >
                  {current.artist}{current.codec ? ` · ${current.codec.toUpperCase()}` : ""}
                </button>
              </>
            ) : (
              <div className="np">Nothing playing</div>
            )}
            {player.error && <div className="error" style={{ fontSize: "0.78rem" }}>{player.error}</div>}
          </div>
        </div>
        <div className="controls">
          <div className="buttons">
            {current && (
              <>
                <button className="ghost" onClick={() => void handleToggleFavorite(current.id)} aria-label="Toggle favorite">
                  {favoriteTrackIds.has(current.id) ? "♥" : "♡"}
                </button>
                <button
                  className="ghost"
                  disabled={downloadingIds.has(current.id)}
                  title={downloadedIds.has(current.id) ? "Remove offline copy" : "Save for offline playback"}
                  onClick={() => void handleToggleDownload(current.id)}
                >
                  {downloadingIds.has(current.id) ? "…" : downloadedIds.has(current.id) ? "✓" : "↓"}
                </button>
              </>
            )}
            <button className={player.repeatMode !== "off" ? "chip active" : "chip"} onClick={() => engine.cycleRepeatMode()}>
              Repeat: {player.repeatMode === "off" ? "Off" : player.repeatMode === "all" ? "All" : "One"}
            </button>
            <button className="ghost" onClick={() => engine.previous()}>Prev</button>
            <button
              onClick={() => {
                if (current) {
                  engine.setStatus(player.status === "playing" ? "paused" : "playing");
                } else if (tab === "playlists" && selectedPlaylist && selectedPlaylistTracks.length > 0) {
                  setPlaySource({ kind: "playlist", playlist: selectedPlaylist });
                  engine.playQueue(selectedPlaylistTracks.map(toQueueTrack), 0);
                } else if (displayedTracks.length > 0) {
                  if (selectedAlbum) {
                    setPlaySource({ kind: "album", album: selectedAlbum, artistName: selectedArtist || undefined });
                  } else if (selectedArtist) {
                    setPlaySource({ kind: "artist", artistName: selectedArtist });
                  } else {
                    setPlaySource({ kind: "all_tracks" });
                  }
                  engine.playQueue(displayedTracks.map(toQueueTrack), 0);
                }
              }}
            >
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

      {albumMenu && (
        <div className="ctx-backdrop" onClick={() => setAlbumMenu(null)} onContextMenu={(e) => { e.preventDefault(); setAlbumMenu(null); }}>
          <div
            className="ctx-menu"
            style={{ top: Math.min(albumMenu.y, window.innerHeight - 160), left: Math.min(albumMenu.x, window.innerWidth - 200) }}
            onClick={(e) => e.stopPropagation()}
          >
            <button
              className="ctx-item"
              onClick={async () => {
                const target = albumMenu.album;
                setAlbumMenu(null);
                const detail = await client.getAlbum(target.id);
                setPlaySource({ kind: "album", album: detail.album || target, artistName: selectedArtist || undefined });
                engine.playQueue(detail.tracks.map(toQueueTrack), 0);
              }}
            >
              Play Album
            </button>
            <button
              className="ctx-item"
              onClick={async () => {
                const target = albumMenu.album;
                setAlbumMenu(null);
                const detail = await client.getAlbum(target.id);
                handleShuffleTracks(detail.tracks, { kind: "album", album: detail.album || target, artistName: selectedArtist || undefined });
              }}
            >
              Shuffle Album
            </button>
            {me?.role === "admin" && !albumMenu.album.artwork_id && (
              <button
                className="ctx-item"
                onClick={() => {
                  const target = albumMenu.album;
                  setAlbumMenu(null);
                  void handleFetchArtwork(target);
                }}
              >
                Fetch Cover Art
              </button>
            )}
            {me?.role === "admin" && (
              <button
                className="ctx-item"
                onClick={() => {
                  const target = albumMenu.album;
                  setAlbumMenu(null);
                  const input = document.createElement("input");
                  input.type = "file";
                  input.accept = "image/jpeg,image/png,image/webp";
                  input.onchange = async () => {
                    const file = input.files?.[0];
                    if (!file) return;
                    setPlaylistStatus(`Uploading cover for "${target.title}"...`);
                    try {
                      await client.uploadAlbumArtwork(target.id, file);
                      await refreshLibrary(false);
                      setPlaylistStatus(`Cover uploaded for "${target.title}"`);
                    } catch (err) {
                      setPlaylistStatus(err instanceof Error ? err.message : "Upload failed");
                    }
                  };
                  input.click();
                }}
              >
                Upload Cover Art...
              </button>
            )}
          </div>
        </div>
      )}

      {pendingDeletePlaylist && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="del-pl-title">
          <div className="modal-card">
            <h3 id="del-pl-title" style={{ margin: 0 }}>Delete playlist?</h3>
            <p className="muted" style={{ margin: 0 }}>
              Delete &ldquo;{pendingDeletePlaylist.name}&rdquo; ({pendingDeletePlaylist.item_count} tracks)?
            </p>
            <div className="modal-actions">
              <button className="ghost" onClick={() => setPendingDeletePlaylist(null)}>Cancel</button>
              <button
                className="danger-btn"
                onClick={async () => {
                  const target = pendingDeletePlaylist;
                  setPendingDeletePlaylist(null);
                  await client.deletePlaylist(target.id);
                  const refreshed = (await client.listPlaylists()).items.sort((a, b) => {
                    const af = a.name.toLowerCase() === "favorites" ? 0 : 1;
                    const bf = b.name.toLowerCase() === "favorites" ? 0 : 1;
                    return af !== bf ? af - bf : a.name.localeCompare(b.name);
                  });
                  setPlaylists(refreshed);
                  setPlaylistStatus(`Deleted playlist "${target.name}"`);
                }}
              >
                Delete
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
