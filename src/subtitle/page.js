// `chrome.scripting.executeScript` serializes this function into the page's MAIN world.
export async function readSubtitlePage({ operation, bvid, page, cid }) {
  if (operation === 'wbi') {
    const config = window.UNIFY_HTTP_WBI_CONFIG;
    return typeof config === 'string' ? config : null;
  }

  const player = window.player;

  if (operation === 'target') {
    const state = window.__INITIAL_STATE__;
    const video = state?.videoData;
    let target = null;

    if ((state?.bvid || video?.bvid) === bvid && (!video?.bvid || video.bvid === bvid)) {
      const part = Array.isArray(video?.pages) ? video.pages.find((item) => item.page === page) : null;
      if (part?.cid) {
        target = { bvid, cid: part.cid, title: video.title || document.title, part: part.part || null, source: '__INITIAL_STATE__' };
      } else if (state?.cid && page === 1) {
        target = { bvid, cid: state.cid, title: video?.title || document.title, part: null, source: '__INITIAL_STATE__.cid' };
      }
    }

    try {
      const manifest = player?.getManifest?.();
      const urlCid = new URLSearchParams(location.search).get('cid');
      if (manifest?.bvid === bvid && Number(manifest.p) === page && Number(manifest.cid) &&
          (!urlCid || String(manifest.cid) === urlCid)) {
        const matchingState = target && String(target.cid) === String(manifest.cid);
        const title = matchingState ? target.title : document.querySelector('h1.video-title, h1')?.textContent?.trim() || document.title;
        return { bvid, cid: manifest.cid, title, part: matchingState ? target.part : null, source: 'player.getManifest()' };
      }
    } catch {
      // The player can be unavailable while it switches videos.
    }
    return target;
  }

  if (operation !== 'tracks' || typeof player?.fetch !== 'function') return null;

  const playerMatches = () => {
    const manifest = player.getManifest?.();
    return window.player === player && manifest?.bvid === bvid && String(manifest.cid) === String(cid);
  };

  let timer;
  try {
    if (!playerMatches()) return null;
    // fetch(1) reuses the player's I_UserInfo promise. Limit our wait without aborting it.
    const response = await Promise.race([
      player.fetch(1),
      new Promise((resolve) => { timer = setTimeout(resolve, 4000); }),
    ]);
    if (!playerMatches()) return { stale: true };
    const data = response?.data;
    const tracks = data?.subtitle?.subtitles;
    if (response?.code !== 0 || data?.bvid !== bvid || String(data.cid) !== String(cid) || !Array.isArray(tracks)) {
      return null;
    }
    const mid = player.getUserInfo?.()?.mid;
    if (mid && data.login_mid !== undefined && String(mid) !== String(data.login_mid)) return null;

    return {
      code: 0,
      data: {
        need_login_subtitle: !!data.need_login_subtitle,
        subtitle: {
          subtitles: tracks.filter((track) => typeof track?.subtitle_url === 'string').map((track) => ({
            lan: typeof track.lan === 'string' ? track.lan : '',
            lan_doc: typeof track.lan_doc === 'string' ? track.lan_doc : '',
            subtitle_url: track.subtitle_url,
            type: Number.isFinite(track.type) ? track.type : null,
          })),
        },
      },
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
