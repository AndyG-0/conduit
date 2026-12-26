import type {
  AppTileView as SharedAppTileView,
  AppTileInput as SharedAppTileInput,
} from "@conduit/shared";

export type {
  ThemeSetting,
  Preferences,
  TrendingBanner,
} from "@conduit/shared";

/** One Apple Aerial screensaver video, as `fetch_aerial_catalog` returns it
 * (see `src-tauri/src/screensaver.rs`). Desktop-only, so it lives here and not
 * in `@conduit/shared`. */
export interface AerialVideo {
  name: string;
  url: string;
}

/** A launcher tile as the native backend returns it (see
 * `src-tauri/src/app_config.rs`). On top of the shared fields, desktop tiles
 * carry per-tile domain confinement. `jellyfin_api_key_set` (from
 * `AppTileView`) says whether a Jellyfin API key is stored in the OS keychain
 * — the key itself never round-trips to the frontend, see
 * `jellyfin::set_jellyfin_api_key`. */
export interface AppTile extends SharedAppTileView {
  allowed_domains: string[];
}

export interface AppTileInput extends SharedAppTileInput {
  allowed_domains: string[];
}
