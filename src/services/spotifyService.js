import crypto from 'node:crypto';

const TOKEN_KEY = process.env.SPOTIFY_TOKEN_ENCRYPTION_KEY;
const CLIENT_ID = process.env.SPOTIFY_CLIENT_ID;
const CLIENT_SECRET = process.env.SPOTIFY_CLIENT_SECRET;
const REDIRECT_URI = process.env.SPOTIFY_REDIRECT_URI;
const STATE_TTL_MS = 10 * 60 * 1000;
const pendingStates = new Map();

function requireConfig() {
  if (!CLIENT_ID || !CLIENT_SECRET || !REDIRECT_URI || !TOKEN_KEY) {
    throw new Error('Spotify is not configured. Set SPOTIFY_CLIENT_ID, SPOTIFY_CLIENT_SECRET, SPOTIFY_REDIRECT_URI, and SPOTIFY_TOKEN_ENCRYPTION_KEY.');
  }
  const key = Buffer.from(TOKEN_KEY, 'hex');
  if (key.length !== 32) throw new Error('SPOTIFY_TOKEN_ENCRYPTION_KEY must be 64 hexadecimal characters (32 bytes).');
  return key;
}

function encrypt(value) {
  const key = requireConfig();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return { iv: iv.toString('hex'), data: encrypted.toString('hex'), tag: cipher.getAuthTag().toString('hex') };
}

function decrypt(payload) {
  const key = requireConfig();
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'hex'));
  const decoded = Buffer.concat([decipher.update(Buffer.from(payload.data, 'hex')), decipher.final()]);
  return JSON.parse(decoded.toString('utf8'));
}

function tokenKey(userId) {
  return `integration:spotify:user:${userId}`;
}

function pruneStates() {
  const now = Date.now();
  for (const [state, entry] of pendingStates) {
    if (entry.expiresAt <= now) pendingStates.delete(state);
  }
}

export function createSpotifyAuthorizationUrl(discordUserId) {
  requireConfig();
  pruneStates();
  const state = crypto.randomBytes(32).toString('hex');
  pendingStates.set(state, { discordUserId, expiresAt: Date.now() + STATE_TTL_MS });
  const params = new URLSearchParams({
    client_id: CLIENT_ID,
    response_type: 'code',
    redirect_uri: REDIRECT_URI,
    scope: 'playlist-read-private playlist-read-collaborative',
    state,
  });
  return `https://accounts.spotify.com/authorize?${params.toString()}`;
}

export function consumeSpotifyState(state) {
  pruneStates();
  const entry = pendingStates.get(state);
  pendingStates.delete(state);
  return entry && entry.expiresAt > Date.now() ? entry.discordUserId : null;
}

async function spotifyTokenRequest(body) {
  requireConfig();
  const credentials = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
  const response = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${credentials}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error_description || payload.error || 'Spotify token request failed.');
  return payload;
}

export async function exchangeSpotifyCode(code, discordUserId, db) {
  const tokens = await spotifyTokenRequest({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
  });
  const previous = await getSpotifyTokens(db, discordUserId).catch(() => null);
  const record = {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token || previous?.refreshToken,
    expiresAt: Date.now() + (tokens.expires_in * 1000),
    scope: tokens.scope,
    connectedAt: Date.now(),
  };
  if (!record.refreshToken) throw new Error('Spotify did not return a refresh token.');
  await db.set(tokenKey(discordUserId), encrypt(record));
}

export async function getSpotifyTokens(db, discordUserId) {
  const stored = await db.get(tokenKey(discordUserId), null);
  return stored ? decrypt(stored) : null;
}

async function getValidAccessToken(db, discordUserId) {
  const tokens = await getSpotifyTokens(db, discordUserId);
  if (!tokens) return null;
  if (tokens.expiresAt > Date.now() + 60_000) return tokens.accessToken;
  if (!tokens.refreshToken) throw new Error('Spotify connection expired. Please reconnect with /spotify connect.');
  const refreshed = await spotifyTokenRequest({
    grant_type: 'refresh_token',
    refresh_token: tokens.refreshToken,
  });
  const updated = {
    ...tokens,
    accessToken: refreshed.access_token,
    refreshToken: refreshed.refresh_token || tokens.refreshToken,
    expiresAt: Date.now() + (refreshed.expires_in * 1000),
  };
  await db.set(tokenKey(discordUserId), encrypt(updated));
  return updated.accessToken;
}

export async function getSpotifyPlaylists(db, discordUserId) {
  const accessToken = await getValidAccessToken(db, discordUserId);
  if (!accessToken) return null;
  const response = await fetch('https://api.spotify.com/v1/me/playlists?limit=50', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401) throw new Error('Spotify authorization expired. Please reconnect with /spotify connect.');
    throw new Error(payload.error?.message || 'Could not retrieve Spotify playlists.');
  }
  return (payload.items || []).map((playlist) => ({
    name: playlist.name,
    url: playlist.external_urls?.spotify,
    tracks: playlist.tracks?.total ?? 0,
    owner: playlist.owner?.display_name || 'Unknown',
    public: playlist.public,
  }));
}

export async function disconnectSpotify(db, discordUserId) {
  await db.delete(tokenKey(discordUserId));
}
