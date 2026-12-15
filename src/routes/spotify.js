import { Router } from 'express';
import { consumeSpotifyState, exchangeSpotifyCode } from '../services/spotifyService.js';
import { logger } from '../utils/logger.js';

export function createSpotifyRouter(client) {
  const router = Router();

  router.get('/callback', async (req, res) => {
    const { code, state, error } = req.query;
    if (error) {
      return res.status(400).send('Spotify authorization was cancelled or denied. You can close this page.');
    }
    if (typeof code !== 'string' || typeof state !== 'string') {
      return res.status(400).send('Missing Spotify authorization details. Return to Discord and try /spotify connect again.');
    }

    const discordUserId = consumeSpotifyState(state);
    if (!discordUserId) {
      return res.status(400).send('This Spotify connection link expired or was already used. Return to Discord and try /spotify connect again.');
    }

    try {
      await exchangeSpotifyCode(code, discordUserId, client.db);
      return res.status(200).send('Spotify is connected. You can return to Discord and use /spotify playlists.');
    } catch (err) {
      logger.error('Spotify OAuth callback failed:', err);
      return res.status(500).send('Could not finish connecting Spotify. Check the bot configuration and try again.');
    }
  });

  return router;
}
