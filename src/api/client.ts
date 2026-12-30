export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  detail?: string;
  code: string;
  request_id?: string;
  retryable?: boolean;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(problem: ProblemDetails) {
    super(problem.detail || problem.title || problem.code);
    this.status = problem.status;
    this.code = problem.code;
  }
}

export interface TokenResponse {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in_seconds: number;
  device_id: string;
}

export interface Album {
  id: string;
  title: string;
  artist_name?: string;
  artwork_id?: string;
  track_count?: number;
}

export interface MusicFile {
  id: string;
  codec: string;
  bitrate_kbps: number;
  status: string;
}

export interface Track {
  id: string;
  title: string;
  album_title?: string;
  artists?: string[];
  artwork_id?: string;
  track_number: number;
  duration_ms: number;
  files?: MusicFile[];
}

export interface Page<T> {
  items: T[];
  next_cursor?: string;
  has_more: boolean;
}

export interface SearchResult {
  query: string;
  tracks: Track[];
}

export class EnfiladeClient {
  private baseUrl: string;
  private accessToken = "";
  private refreshToken = "";
  private onTokensChanged?: (t: { accessToken: string; refreshToken: string }) => void;

  constructor(baseUrl = "http://127.0.0.1:8080", onTokensChanged?: (t: { accessToken: string; refreshToken: string }) => void) {
    this.baseUrl = baseUrl.replace(/\/+$/, "");
    this.onTokensChanged = onTokensChanged;
  }

  setBaseUrl(url: string) {
    this.baseUrl = url.replace(/\/+$/, "");
  }

  setTokens(accessToken: string, refreshToken: string) {
    this.accessToken = accessToken;
    this.refreshToken = refreshToken;
  }

  clearTokens() {
    this.accessToken = "";
    this.refreshToken = "";
  }

  async login(username: string, password: string): Promise<TokenResponse> {
    const res = await this.request<TokenResponse>(
      "POST",
      "/api/v1/auth/login",
      {
        username,
        password,
        device_name: "enfilade-desktop",
        platform: "macos",
        client_name: "enfilade-desktop",
        client_version: "0.1.0",
      },
      false,
    );
    this.accessToken = res.access_token;
    this.refreshToken = res.refresh_token;
    this.onTokensChanged?.({ accessToken: this.accessToken, refreshToken: this.refreshToken });
    return res;
  }

  async logout(): Promise<void> {
    try {
      await this.request<void>("POST", "/api/v1/auth/logout");
    } finally {
      this.clearTokens();
      this.onTokensChanged?.({ accessToken: "", refreshToken: "" });
    }
  }

  listAlbums(limit = 100): Promise<Page<Album>> {
    return this.request("GET", `/api/v1/albums?limit=${limit}`);
  }

  getAlbum(id: string): Promise<{ album: Album; tracks: Track[] }> {
    return this.request("GET", `/api/v1/albums/${encodeURIComponent(id)}`);
  }

  listTracks(limit = 100): Promise<Page<Track>> {
    return this.request("GET", `/api/v1/tracks?limit=${limit}`);
  }

  search(query: string): Promise<SearchResult> {
    return this.request("GET", `/api/v1/search?q=${encodeURIComponent(query)}&limit=50`);
  }

  issueStreamToken(trackId: string): Promise<{ stream_token: string; expires_at: string }> {
    return this.request("POST", `/api/v1/tracks/${encodeURIComponent(trackId)}/stream-token`);
  }

  streamUrl(trackId: string, streamToken: string): string {
    return `${this.baseUrl}/api/v1/tracks/${encodeURIComponent(trackId)}/stream?st=${encodeURIComponent(streamToken)}&mode=direct`;
  }

  recordPlaybackEvent(trackId: string, playedMs: number, positionMs: number, completed: boolean): Promise<unknown> {
    return this.request("POST", "/api/v1/playback/events", {
      track_id: trackId,
      played_ms: Math.round(playedMs),
      position_ms: Math.round(positionMs),
      completed,
    });
  }

  private async tryRefresh(): Promise<boolean> {
    if (!this.refreshToken) return false;
    const resp = await fetch(`${this.baseUrl}/api/v1/auth/refresh`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: this.refreshToken }),
    });
    if (!resp.ok) {
      this.clearTokens();
      this.onTokensChanged?.({ accessToken: "", refreshToken: "" });
      return false;
    }
    const data = (await resp.json()) as TokenResponse;
    this.accessToken = data.access_token;
    this.refreshToken = data.refresh_token;
    this.onTokensChanged?.({ accessToken: this.accessToken, refreshToken: this.refreshToken });
    return true;
  }

  private async request<T>(method: string, path: string, body?: unknown, auth = true, retried = false): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (auth && this.accessToken) headers["Authorization"] = `Bearer ${this.accessToken}`;

    const resp = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    if (resp.status === 401 && auth && !retried && (await this.tryRefresh())) {
      return this.request<T>(method, path, body, auth, true);
    }
    if (!resp.ok) {
      let problem: ProblemDetails = { type: "about:blank", title: resp.statusText, status: resp.status, code: "HTTP_ERROR" };
      try {
        problem = (await resp.json()) as ProblemDetails;
      } catch {
        // fallback
      }
      throw new ApiError(problem);
    }
    if (resp.status === 204) return undefined as T;
    return (await resp.json()) as T;
  }
}
