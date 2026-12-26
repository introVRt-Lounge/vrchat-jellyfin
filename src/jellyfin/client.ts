// src/jellyfin/client.ts

import { Api, Jellyfin } from "@jellyfin/sdk";
import { getUserViewsApi } from "@jellyfin/sdk/lib/utils/api/user-views-api";
import { getItemsApi } from "@jellyfin/sdk/lib/utils/api/items-api";
import { getInstantMixApi } from "@jellyfin/sdk/lib/utils/api/instant-mix-api";
import { getSearchApi } from "@jellyfin/sdk/lib/utils/api/search-api";
import { getMusicGenresApi } from "@jellyfin/sdk/lib/utils/api/music-genres-api";
import { ItemFields } from "@jellyfin/sdk/lib/generated-client/models/item-fields";
import { BaseItemKind } from "@jellyfin/sdk/lib/generated-client/models/base-item-kind";
import { ItemSortBy } from "@jellyfin/sdk/lib/models/api/item-sort-by";
import { SortOrder } from "@jellyfin/sdk/lib/generated-client/models/sort-order";
import axios from "axios";
import fetch from "node-fetch";
import { resolve } from "path";
import { attachAxiosAuthRetry, withJellyfinAuthRetry } from "./authRetry";
import { logJellyfinError } from "./safeLog";
import { ProxyOptions, SubtitleMethod } from "./proxy/proxy";
import {
    buildPublicImageUrl,
    buildUpstreamImageUrl,
    ImageUrlOptions,
} from "./imageUrl";
import { mapItemToListItem, mapSearchHintToListItem } from "./listItems";
import { filterSeasonItems } from "./browseNav";
import { assertSafeJellyfinDeviceId, resolveJellyfinDeviceId } from "./deviceId";
import {
    mapAlbumItem,
    mapAlbumTrack,
    sortAlbumTracks,
    totalRuntimeTicks,
    type AlbumListItem,
    type AlbumTrack,
} from "./albumCatalog";
import { ITEM_PAGE_SIZE, nextItemPageStart } from "./itemPages";
import { RECENT_ALBUM_LIMIT, SEARCH_ALBUM_LIMIT } from "./albumListQuery";
import { artistNameMatches, type MixTrack } from "../audio/listenMix";
import {
    albumSearchQueries,
    albumSearchTokens,
    groupTrackNamesByAlbum,
    mergeAlbumSearchResults,
    publicAlbumSearchCard,
} from "./albumSearch";
import { collapseAlbumRows } from "./albumCollapse";

const encodingSettings: Record<string, string> = require(resolve("./encodingSettings.js")).encodingSettings;

export default class JellyfinClient {
    public static readonly APP_NAME = "Jellyfin VRChat Proxy (jellyfin-vrchat)";

    private _sdk: Jellyfin;
    private _api: Api;
    private authListener?: (ready: boolean) => void;

    public userId?: string;

    constructor(public serverUrl: string, private username: string, private password: string) {
        // Ensure the serverUrl does not end with a slash
        this.serverUrl = serverUrl.replace(/\/+$/, "");

        const deviceId = resolveJellyfinDeviceId();
        assertSafeJellyfinDeviceId(deviceId);

        this._sdk = new Jellyfin({
            clientInfo: {
                name: JellyfinClient.APP_NAME,
                version: process.env.npm_package_version || "0.0.0",
            },
            deviceInfo: {
                name: `${JellyfinClient.APP_NAME} ${process.env.npm_package_version || "0.0.0"} | ${process.platform} | ${process.arch}`,
                id: deviceId,
            },
        });

        const axiosInstance = axios.create();
        this._api = this._sdk.createApi(this.serverUrl, undefined, axiosInstance);
        attachAxiosAuthRetry(
            axiosInstance,
            () => this.authenticate(),
            () => this._api.authorizationHeader,
        );
    }

    public setAuthListener(listener: (ready: boolean) => void) {
        this.authListener = listener;
    }

    public get apiKey() {
        return this._api.accessToken;
    }

    public async authenticate() {
        try {
            const auth = await this._api.authenticateUserByName(this.username, this.password);
            this.userId = auth.data.User?.Id;
            const ready = auth.status == 200;
            this.authListener?.(ready);
            return ready;
        } catch (e) {
            logJellyfinError("Failed to authenticate with Jellyfin, check your username and password", e);
            this.authListener?.(false);
            return false; // Return false instead of exiting
        }
    }

    public async getPlayableMedia() {
        const viewsResponse = await getUserViewsApi(this._api).getUserViews({
            userId: this.userId!,
        });

        const views = viewsResponse.data.Items || [];
        const items = await Promise.all(
            views.map(async (view) => {
                const itemsResponse = await this.getSubItemsRecursive(view.Id!);

                return {
                    itemId: view.Id,
                    name: view.Name,
                    subItems: itemsResponse,
                };
            })
        ).catch((e) => {
            logJellyfinError("Failed to get playable media", e);
        });
        return items;
    }

    public async getSubItems(parent: string) {
        const itemsResponse = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            parentId: parent,
        });

        return itemsResponse.data.Items;
    }

    public async getSubItemsRecursive(parent: string): Promise<NestedItem[]> {
        const items = await this.getSubItems(parent);

        if (!items || items.length == 0) {
            return [];
        }

        const subItems = await Promise.all(
            items.map(async (item) => {
                if (!item.IsFolder) {
                    return {
                        itemId: item.Id!,
                        name: item.Name || undefined,
                        playable: item.MediaType == "Video",
                        episode: item.IndexNumber || undefined,
                    };
                }

                return {
                    itemId: item.Id!,
                    name: item.Name || undefined,
                    subItems: await this.getSubItemsRecursive(item.Id!),
                };
            })
        );

        return subItems;
    }

    /** Build Jellyfin Videos/.../stream URL (includes api_key). Used by proxy + OCI HLS bake. */
    public buildVideoStreamUrl(itemId: string, options?: ProxyOptions): string {
        const url = new URL(`${this.serverUrl}/Videos/${itemId}/stream`);
        url.searchParams.set("api_key", this.apiKey);

        // Default encoding settings
        url.searchParams.set("container", "mp4");
        url.searchParams.set("audioCodec", "aac");
        url.searchParams.set("videoCodec", "h264");

        // Override encoding settings if provided
        for (const [k, v] of Object.entries(encodingSettings)) {
            url.searchParams.set(k, v);
        }

        // Include subtitle parameters if provided
        if (options?.subtitleStreamIndex !== undefined) {
            url.searchParams.set("SubtitleMethod", options.subtitleMethod || SubtitleMethod.Encode);
            url.searchParams.set("SubtitleCodec", "srt"); // Adjust the codec if necessary
            url.searchParams.set("SubtitleStreamIndex", options.subtitleStreamIndex.toString());
        }

        if (options?.mediaSourceId) {
            url.searchParams.set("MediaSourceId", options.mediaSourceId);
        }

        return url.toString();
    }

    /**
     * Direct file stream for ffmpeg bake (no Jellyfin live-transcode).
     * `static=true` avoids SubtitleMethod defaults that break HTTP input to ffmpeg.
     */
    public buildStaticMediaUrl(itemId: string, mediaSourceId?: string): string {
        const url = new URL(`${this.serverUrl}/Videos/${itemId}/stream`);
        url.searchParams.set("api_key", this.apiKey);
        url.searchParams.set("static", "true");
        if (mediaSourceId) {
            url.searchParams.set("MediaSourceId", mediaSourceId);
        }
        return url.toString();
    }

    /**
     * Audition snippet, seeked and transcoded by Jellyfin.
     *
     * Deliberately not the static file. A snippet from the middle means seeking,
     * and a byte offset into a static file lands mid-frame with no container
     * header - fine for MP3, fatal for FLAC or M4A. Jellyfin knows every
     * container we hold, so it does the seek and hands back a playable MP3.
     */
    public buildAudioPreviewUrl(itemId: string, startTimeTicks: number, bitRate: number): string {
        const url = new URL(`${this.serverUrl}/Audio/${itemId}/stream.mp3`);
        url.searchParams.set("api_key", this.apiKey);
        url.searchParams.set("audioCodec", "mp3");
        url.searchParams.set("audioBitRate", String(bitRate));
        url.searchParams.set("startTimeTicks", String(Math.max(0, Math.round(startTimeTicks))));
        return url.toString();
    }

    /** Original audio file for album bake (no Jellyfin transcode). */
    public buildStaticAudioUrl(itemId: string): string {
        const url = new URL(`${this.serverUrl}/Audio/${itemId}/stream`);
        url.searchParams.set("api_key", this.apiKey);
        url.searchParams.set("static", "true");
        return url.toString();
    }

    public async getVideoStream(itemId: string, options?: ProxyOptions) {
        return withJellyfinAuthRetry(async () => {
            const streamUrl = this.buildVideoStreamUrl(itemId, options);
            console.log(`Requesting video stream from ${streamUrl.replace(/api_key=[^&]+/, "api_key=REDACTED")}`);

            const response = await fetch(streamUrl, {
                headers: {
                    "User-Agent": JellyfinClient.APP_NAME,
                },
            });
            if (response.status === 401) {
                throw Object.assign(new Error("Jellyfin stream unauthorized"), { status: 401 });
            }
            return response;
        }, () => this.authenticate());
    }

    // New method to fetch available subtitle streams
    public async getSubtitleStreams(itemId: string) {
        const data = await withJellyfinAuthRetry(async () => {
            const url = `${this.serverUrl}/Items/${itemId}?Fields=MediaStreams&api_key=${this.apiKey}`;
            const response = await fetch(url, {
                headers: {
                    "User-Agent": JellyfinClient.APP_NAME,
                },
            });
            if (response.status === 401) {
                throw Object.assign(new Error("Jellyfin item unauthorized"), { status: 401 });
            }
            return response.json();
        }, () => this.authenticate());
        const streams = Array.isArray(data?.MediaStreams) ? data.MediaStreams : [];
        return streams.filter((stream: { Type?: string }) => stream.Type === "Subtitle");
    }

    public getRandomItem(items: NestedItem[]): NestedItem | undefined {
        if (items.length == 0) {
            return undefined;
        }

        const item = items[Math.floor(Math.random() * items.length)];
        if (item.subItems && item.subItems.length > 0) {
            return this.getRandomItem(item.subItems);
        }

        return item;
    }

    // New methods for modern UI
    public async getLibraries() {
        const viewsResponse = await getUserViewsApi(this._api).getUserViews({
            userId: this.userId!,
        });

        const views = viewsResponse.data.Items || [];
        return views.map(view => ({
            itemId: view.Id,
            name: view.Name,
            type: view.CollectionType,
            thumbnailUrl: this.getImageUrl(view.Id!, 'Primary', view.ImageTags),
        }));
    }

    public async getLibraryItems(libraryId: string, searchTerm?: string, limit: number = 50, offset: number = 0) {
        const term = searchTerm?.trim();
        const imageUrl = this.getImageUrl.bind(this);

        // SearchHints is the DB/index path. Do not use Items+MediaStreams here —
        // that hydrates (and can probe) every hit and sounds like a raid rebuild.
        if (term) {
            // Movie+Series only — Episode filename hits dominate TV search and
            // make SearchHints crawl a huge index for little browse value.
            const hintsResponse = await getSearchApi(this._api).get({
                userId: this.userId!,
                searchTerm: term,
                parentId: libraryId,
                startIndex: offset,
                limit,
                includeItemTypes: [BaseItemKind.Movie, BaseItemKind.Series],
                includeMedia: true,
                includePeople: false,
                includeGenres: false,
                includeStudios: false,
                includeArtists: false,
            });
            return (hintsResponse.data.SearchHints || [])
                .map((hint) => mapSearchHintToListItem(hint, imageUrl))
                .filter((row): row is NonNullable<typeof row> => row != null);
        }

        // Recursive Movie/Series only: multi-version movie *folders* hide the
        // actual Movie items one level down (e.g. Tropic Remux + Commentary).
        const itemsResponse = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            parentId: libraryId,
            recursive: true,
            includeItemTypes: [BaseItemKind.Movie, BaseItemKind.Series],
            limit,
            startIndex: offset,
            fields: [ItemFields.PrimaryImageAspectRatio, ItemFields.Path],
            enableTotalRecordCount: false,
        });

        return (itemsResponse.data.Items || [])
            .map((item) => mapItemToListItem(item, imageUrl, { includeSubtitles: false }))
            .filter((row): row is NonNullable<typeof row> => row != null);
    }

    public async getTVShowSeasons(showId: string) {
        const seasonsResponse = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            parentId: showId,
            includeItemTypes: [BaseItemKind.Season],
            fields: [ItemFields.PrimaryImageAspectRatio],
        });

        const seasons = filterSeasonItems(seasonsResponse.data.Items || [], showId);
        return seasons.map(season => ({
            itemId: season.Id,
            name: season.Name,
            index: season.IndexNumber,
            thumbnailUrl: this.getImageUrl(season.Id!, 'Primary', season.ImageTags),
        }));
    }

    public async getSeasonEpisodes(seasonId: string) {
        const episodesResponse = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            parentId: seasonId,
            fields: [ItemFields.PrimaryImageAspectRatio],
        });

        const imageUrl = this.getImageUrl.bind(this);
        return (episodesResponse.data.Items || [])
            .map((episode) => {
                const row = mapItemToListItem(episode, imageUrl, { includeSubtitles: false });
                if (!row) return null;
                return { ...row, index: episode.IndexNumber };
            })
            .filter((row): row is NonNullable<typeof row> => row != null);
    }

    public async getItemDetails(itemId: string) {
        const itemResponse = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            ids: [itemId],
            fields: [
                ItemFields.PrimaryImageAspectRatio,
                ItemFields.MediaStreams,
                ItemFields.MediaSources,
            ],
        });

        const item = itemResponse.data.Items?.[0];
        if (!item) return null;
        return mapItemToListItem(item, this.getImageUrl.bind(this), { includeSubtitles: true });
    }

    public async getMusicAlbums(
        libraryId: string,
        opts: { searchTerm?: string; limit?: number } = {},
    ) {
        const searchTerm = (opts.searchTerm || "").trim();
        const limit = searchTerm
            ? Math.min(opts.limit || SEARCH_ALBUM_LIMIT, SEARCH_ALBUM_LIMIT)
            : Math.min(opts.limit || RECENT_ALBUM_LIMIT, RECENT_ALBUM_LIMIT);
        const imageUrl = this.getImageUrl.bind(this);
        const mapAlbums = (items: Array<Parameters<typeof mapAlbumItem>[0]> | null | undefined) =>
            (items || [])
                .map((item) => mapAlbumItem(item, imageUrl))
                .filter((row): row is AlbumListItem => row != null);

        if (!searchTerm) {
            const fetchLimit = Math.min(Math.max(limit * 4, limit), 80);
            const itemsResponse = await getItemsApi(this._api).getItems({
                userId: this.userId!,
                parentId: libraryId,
                recursive: true,
                includeItemTypes: [BaseItemKind.MusicAlbum],
                sortBy: [ItemSortBy.DateCreated],
                sortOrder: [SortOrder.Descending],
                limit: fetchLimit,
                startIndex: 0,
                fields: [ItemFields.PrimaryImageAspectRatio],
                enableTotalRecordCount: false,
            });
            return collapseAlbumRows(mapAlbums(itemsResponse.data.Items)).slice(0, limit);
        }

        const tokens = albumSearchTokens(searchTerm);
        const albumQueries = albumSearchQueries(searchTerm);
        const albumGroups = await Promise.all(
            albumQueries.map(async (term) => {
                const itemsResponse = await getItemsApi(this._api).getItems({
                    userId: this.userId!,
                    parentId: libraryId,
                    recursive: true,
                    includeItemTypes: [BaseItemKind.MusicAlbum],
                    searchTerm: term,
                    limit: SEARCH_ALBUM_LIMIT,
                    startIndex: 0,
                    fields: [ItemFields.PrimaryImageAspectRatio],
                    enableTotalRecordCount: false,
                });
                return mapAlbums(itemsResponse.data.Items);
            }),
        );

        const [artistResponse, audioGroups] = await Promise.all([
            getItemsApi(this._api).getItems({
                userId: this.userId!,
                parentId: libraryId,
                recursive: true,
                includeItemTypes: [BaseItemKind.MusicArtist],
                searchTerm: tokens[0] || searchTerm,
                limit: 8,
                startIndex: 0,
            }),
            Promise.all(
                albumQueries.map(async (term) => {
                    const audioResponse = await getItemsApi(this._api).getItems({
                        userId: this.userId!,
                        parentId: libraryId,
                        recursive: true,
                        includeItemTypes: [BaseItemKind.Audio],
                        searchTerm: term,
                        limit: SEARCH_ALBUM_LIMIT,
                        startIndex: 0,
                        fields: [ItemFields.ParentId],
                        enableTotalRecordCount: false,
                    });
                    return audioResponse.data.Items || [];
                }),
            ),
        ]);
        const artistIds = (artistResponse.data.Items || [])
            .map((item) => item.Id)
            .filter((id): id is string => Boolean(id));
        let artistAlbums: AlbumListItem[] = [];
        if (artistIds.length) {
            const artistAlbumResponse = await getItemsApi(this._api).getItems({
                userId: this.userId!,
                parentId: libraryId,
                recursive: true,
                includeItemTypes: [BaseItemKind.MusicAlbum],
                albumArtistIds: artistIds,
                sortBy: [ItemSortBy.SortName],
                sortOrder: [SortOrder.Ascending],
                limit: SEARCH_ALBUM_LIMIT,
                startIndex: 0,
                fields: [ItemFields.PrimaryImageAspectRatio],
            });
            artistAlbums = mapAlbums(artistAlbumResponse.data.Items);
        }

        const tracksByAlbum = groupTrackNamesByAlbum(audioGroups.flat());
        let trackAlbums: Array<AlbumListItem & { matchedTrack?: string }> = [];
        const trackAlbumIds = [...tracksByAlbum.keys()];
        if (trackAlbumIds.length) {
            const trackAlbumResponse = await getItemsApi(this._api).getItems({
                userId: this.userId!,
                ids: trackAlbumIds,
                fields: [ItemFields.PrimaryImageAspectRatio],
            });
            trackAlbums = mapAlbums(
                (trackAlbumResponse.data.Items || []).filter((item) => item.Type === "MusicAlbum"),
            ).map((album) => ({
                ...album,
                matchedTrack: (tracksByAlbum.get(album.itemId) || []).join(" "),
            }));
        }

        const merged = mergeAlbumSearchResults(
            [artistAlbums, ...albumGroups, trackAlbums],
            searchTerm,
            SEARCH_ALBUM_LIMIT,
        );
        return collapseAlbumRows(merged)
            .slice(0, limit)
            .map((row) => publicAlbumSearchCard(row as AlbumListItem & { matchedTrack?: string }));
    }

    public async getInstantMixTracks(itemId: string, limit = 20): Promise<AlbumTrack[]> {
        const mix = await getInstantMixApi(this._api).getInstantMixFromItem({
            id: itemId,
            userId: this.userId!,
            limit,
        });
        return (mix.data.Items || [])
            .map((item) => mapAlbumTrack(item))
            .filter((row): row is AlbumTrack => row != null);
    }

    public async getAudioTrack(trackId: string): Promise<{
        track: AlbumTrack;
        albumId: string | null;
        artist: string | null;
        thumbnailUrl: string | null;
    } | null> {
        const response = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            ids: [trackId],
            fields: [ItemFields.PrimaryImageAspectRatio],
        });
        const item = response.data.Items?.[0];
        if (!item || item.Type !== "Audio" || !item.Id) return null;
        const track = mapAlbumTrack(item);
        if (!track) return null;
        const albumId = item.AlbumId || item.ParentId || null;
        const thumbId = albumId || item.Id;
        return {
            track,
            albumId,
            artist: (item.AlbumArtist || item.Artists?.[0] || null) as string | null,
            thumbnailUrl: this.getImageUrl(thumbId, "Primary", item.ImageTags),
        };
    }

    public async getAlbumDetails(albumId: string): Promise<{
        album: AlbumListItem;
        tracks: AlbumTrack[];
        runtimeTicks: number;
        musicBrainzArtistId: string | null;
    } | null> {
        const albumResponse = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            ids: [albumId],
            fields: [ItemFields.PrimaryImageAspectRatio, ItemFields.ProviderIds],
        });
        const albumItem = albumResponse.data.Items?.[0];
        if (!albumItem || albumItem.Type !== "MusicAlbum") {
            return null;
        }
        const album = mapAlbumItem(albumItem, this.getImageUrl.bind(this));
        if (!album) return null;

        const rawTracks = [];
        let startIndex = 0;
        while (true) {
            const tracksResponse = await getItemsApi(this._api).getItems({
                userId: this.userId!,
                parentId: albumId,
                recursive: true,
                includeItemTypes: [BaseItemKind.Audio],
                limit: ITEM_PAGE_SIZE,
                startIndex,
                fields: [ItemFields.PrimaryImageAspectRatio],
                enableTotalRecordCount: true,
            });
            const items = tracksResponse.data.Items || [];
            rawTracks.push(...items);
            const next = nextItemPageStart(
                startIndex,
                items.length,
                ITEM_PAGE_SIZE,
                tracksResponse.data.TotalRecordCount,
            );
            if (next == null) break;
            startIndex = next;
        }
        const tracks = sortAlbumTracks(
            rawTracks
                .map((item) => mapAlbumTrack(item))
                .filter((row): row is AlbumTrack => row != null),
        );
        return {
            album,
            tracks,
            runtimeTicks: album.runtimeTicks ?? totalRuntimeTicks(tracks),
            musicBrainzArtistId: albumItem.ProviderIds?.MusicBrainzAlbumArtist || null,
        };
    }

    public async getLocalArtistTracks(
        artistName: string,
        artistMbid: string,
        limit = 4,
    ): Promise<Array<AlbumTrack & { artist: string | null; artistMbid: string | null; albumId: string | null }>> {
        const artists = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            searchTerm: artistName,
            recursive: true,
            includeItemTypes: [BaseItemKind.MusicArtist],
            limit: 12,
            fields: [ItemFields.ProviderIds],
        });
        const match = (artists.data.Items || []).find((item) => {
            if (!item.Id || !item.Name) return false;
            if (!artistNameMatches(artistName, item.Name)) return false;
            const localMbid = item.ProviderIds?.MusicBrainzArtist;
            return !localMbid || !artistMbid || localMbid === artistMbid;
        });
        if (!match?.Id) return [];
        const tracks = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            artistIds: [match.Id],
            recursive: true,
            includeItemTypes: [BaseItemKind.Audio],
            limit,
            fields: [ItemFields.ProviderIds],
        });
        const rows: Array<
            AlbumTrack & { artist: string | null; artistMbid: string | null; albumId: string | null }
        > = [];
        for (const item of tracks.data.Items || []) {
            const track = mapAlbumTrack(item);
            if (!track) continue;
            rows.push({
                ...track,
                artist: item.AlbumArtist || item.Artists?.[0] || artistName,
                artistMbid: item.ProviderIds?.MusicBrainzArtist || artistMbid,
                albumId: item.AlbumId || item.ParentId || null,
            });
        }
        return rows;
    }

    public async listMusicGenres(libraryId: string): Promise<string[]> {
        const response = await getMusicGenresApi(this._api).getMusicGenres({
            userId: this.userId!,
            parentId: libraryId,
            sortBy: ["SortName"],
            sortOrder: [SortOrder.Ascending],
            enableTotalRecordCount: false,
        });
        const names = (response.data.Items || [])
            .map((item) => (typeof item.Name === "string" ? item.Name.trim() : ""))
            .filter(Boolean);
        return [...new Set(names)].sort((a, b) => a.localeCompare(b));
    }

    /**
     * Map MusicBrainz recording / track ids under a music library to local MixTracks.
     * Cached briefly so genre radio can resolve ListenBrainz tag neighborhoods.
     */
    public async getTracksByRecordingMbids(
        libraryId: string,
        recordingMbids: string[],
    ): Promise<MixTrack[]> {
        const index = await this.getRecordingIndex(libraryId);
        const preferred: MixTrack[] = [];
        const seen = new Set<string>();
        for (const mbid of recordingMbids) {
            const hit = index.byRecording.get(mbid.trim().toLowerCase());
            if (!hit || seen.has(hit.itemId)) continue;
            seen.add(hit.itemId);
            preferred.push(hit);
        }
        return preferred;
    }

    public async getLocalGenreTracks(libraryId: string, genre: string, limit = 200): Promise<MixTrack[]> {
        const response = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            parentId: libraryId,
            recursive: true,
            includeItemTypes: [BaseItemKind.Audio],
            genres: [genre],
            limit,
            fields: [ItemFields.ProviderIds],
            enableTotalRecordCount: false,
        });
        const rows: MixTrack[] = [];
        for (const item of response.data.Items || []) {
            const mapped = mapAlbumTrack(item);
            if (!mapped) continue;
            rows.push({
                itemId: mapped.itemId,
                name: mapped.name,
                artist: item.AlbumArtist || item.Artists?.[0] || null,
                artistMbid: item.ProviderIds?.MusicBrainzArtist || null,
                albumId: item.AlbumId || item.ParentId || null,
                runtimeTicks: mapped.runtimeTicks,
            });
        }
        return rows;
    }

    /** Track search for the mix cart. Without a library id it searches every audio item. */
    public async searchMusicTracks(
        libraryId: string | undefined,
        searchTerm: string,
        limit = 25,
    ): Promise<Array<MixTrack & { thumbnailUrl: string | null }>> {
        const term = searchTerm.trim();
        if (!term) return [];
        const response = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            parentId: libraryId || undefined,
            recursive: true,
            includeItemTypes: [BaseItemKind.Audio],
            searchTerm: term,
            limit,
            startIndex: 0,
            fields: [ItemFields.ParentId, ItemFields.PrimaryImageAspectRatio],
            enableTotalRecordCount: false,
        });
        const rows: Array<MixTrack & { thumbnailUrl: string | null }> = [];
        for (const item of response.data.Items || []) {
            const mapped = mapAlbumTrack(item);
            if (!mapped) continue;
            const albumId = item.AlbumId || item.ParentId || null;
            rows.push({
                itemId: mapped.itemId,
                name: mapped.name,
                artist: item.AlbumArtist || item.Artists?.[0] || null,
                albumId,
                runtimeTicks: mapped.runtimeTicks,
                thumbnailUrl: this.getImageUrl(albumId || mapped.itemId, "Primary", item.ImageTags),
            });
        }
        return rows;
    }

    /**
     * Page every audio item in a library for the local search index.
     *
     * Deliberately slow and deliberately once: this is the 109s full pull, run
     * as a background job so interactive search never waits on Jellyfin again.
     * Pulls the fields a mix builder actually filters on - genre, year, play
     * count, favourite, date added - which the lighter queries skip.
     */
    public async pageLibraryTracksForIndex(
        libraryId: string,
        onPage: (
            rows: Array<{
                itemId: string;
                name: string | null;
                artist: string | null;
                album: string | null;
                albumId: string | null;
                genres: string[];
                year: number | null;
                runtimeTicks: number | null;
                playCount: number;
                favorite: boolean;
                createdAt: string | null;
            }>,
            scanned: number,
        ) => void,
    ): Promise<number> {
        let startIndex = 0;
        let scanned = 0;
        while (true) {
            const response = await getItemsApi(this._api).getItems({
                userId: this.userId!,
                parentId: libraryId,
                recursive: true,
                includeItemTypes: [BaseItemKind.Audio],
                limit: ITEM_PAGE_SIZE,
                startIndex,
                fields: [ItemFields.Genres, ItemFields.ParentId, ItemFields.DateCreated],
                enableTotalRecordCount: true,
            });
            const items = response.data.Items || [];
            onPage(
                items
                    .filter((item) => item.Id)
                    .map((item) => ({
                        itemId: item.Id!,
                        name: item.Name ?? null,
                        artist: (item.AlbumArtist || item.Artists?.[0] || null) as string | null,
                        album: (item.Album as string) ?? null,
                        albumId: item.AlbumId || item.ParentId || null,
                        genres: Array.isArray(item.Genres) ? item.Genres.filter(Boolean) : [],
                        year: typeof item.ProductionYear === "number" ? item.ProductionYear : null,
                        runtimeTicks:
                            typeof item.RunTimeTicks === "number" ? item.RunTimeTicks : null,
                        playCount: Number(item.UserData?.PlayCount || 0),
                        favorite: Boolean(item.UserData?.IsFavorite),
                        createdAt: (item.DateCreated as string) ?? null,
                    })),
                scanned,
            );
            scanned += items.length;
            const next = nextItemPageStart(
                startIndex,
                items.length,
                ITEM_PAGE_SIZE,
                response.data.TotalRecordCount,
            );
            if (next == null) break;
            startIndex = next;
        }
        return scanned;
    }

    /** Resolve a hand-picked running order; the caller's id order is the bake order. */
    public async getAudioTracksByIds(trackIds: string[]): Promise<MixTrack[]> {
        if (!trackIds.length) return [];
        const response = await getItemsApi(this._api).getItems({
            userId: this.userId!,
            ids: trackIds,
            fields: [ItemFields.ParentId],
        });
        const byId = new Map<string, MixTrack>();
        for (const item of response.data.Items || []) {
            if (item.Type !== "Audio") continue;
            const mapped = mapAlbumTrack(item);
            if (!mapped) continue;
            byId.set(mapped.itemId, {
                itemId: mapped.itemId,
                name: mapped.name,
                artist: item.AlbumArtist || item.Artists?.[0] || null,
                albumId: item.AlbumId || item.ParentId || null,
                runtimeTicks: mapped.runtimeTicks,
            });
        }
        return trackIds
            .map((id) => byId.get(id))
            .filter((row): row is MixTrack => row != null);
    }

    private recordingIndexCache = new Map<
        string,
        { at: number; byRecording: Map<string, MixTrack>; tracks: MixTrack[] }
    >();

    private async getRecordingIndex(libraryId: string): Promise<{
        byRecording: Map<string, MixTrack>;
        tracks: MixTrack[];
    }> {
        const cached = this.recordingIndexCache.get(libraryId);
        if (cached && Date.now() - cached.at < 10 * 60 * 1000) {
            return { byRecording: cached.byRecording, tracks: cached.tracks };
        }
        const byRecording = new Map<string, MixTrack>();
        const tracks: MixTrack[] = [];
        let startIndex = 0;
        while (true) {
            const response = await getItemsApi(this._api).getItems({
                userId: this.userId!,
                parentId: libraryId,
                recursive: true,
                includeItemTypes: [BaseItemKind.Audio],
                limit: ITEM_PAGE_SIZE,
                startIndex,
                fields: [ItemFields.ProviderIds],
                enableTotalRecordCount: true,
            });
            const items = response.data.Items || [];
            for (const item of items) {
                const mapped = mapAlbumTrack(item);
                if (!mapped) continue;
                const track: MixTrack = {
                    itemId: mapped.itemId,
                    name: mapped.name,
                    artist: item.AlbumArtist || item.Artists?.[0] || null,
                    artistMbid: item.ProviderIds?.MusicBrainzArtist || null,
                    albumId: item.AlbumId || item.ParentId || null,
                    runtimeTicks: mapped.runtimeTicks,
                };
                tracks.push(track);
                for (const key of [
                    item.ProviderIds?.MusicBrainzRecording,
                    item.ProviderIds?.MusicBrainzTrack,
                ]) {
                    const mbid = typeof key === "string" ? key.trim().toLowerCase() : "";
                    if (mbid && !byRecording.has(mbid)) byRecording.set(mbid, track);
                }
            }
            const next = nextItemPageStart(
                startIndex,
                items.length,
                ITEM_PAGE_SIZE,
                response.data.TotalRecordCount,
            );
            if (next == null) break;
            startIndex = next;
        }
        this.recordingIndexCache.set(libraryId, {
            at: Date.now(),
            byRecording,
            tracks,
        });
        return { byRecording, tracks };
    }

    /**
     * Browser-safe thumbnail path proxied by this app (`/img/:itemId`).
     * Never includes Jellyfin hostnames or api_key.
     */
    private getImageUrl(
        itemId: string,
        imageType: string,
        imageTags?: { [key: string]: string } | null,
    ): string | null {
        const tag = imageTags?.[imageType];
        return buildPublicImageUrl(itemId, imageType, tag ? { tag } : {});
    }

    /** Server-side fetch of a Jellyfin item image (credential stays here). */
    public async getItemImage(itemId: string, imageType: string, options: ImageUrlOptions = {}) {
        return withJellyfinAuthRetry(async () => {
            const url = buildUpstreamImageUrl(this.serverUrl, itemId, imageType, this.apiKey, options);
            const response = await fetch(url, {
                headers: {
                    "User-Agent": JellyfinClient.APP_NAME,
                },
            });
            if (response.status === 401) {
                throw Object.assign(new Error("Jellyfin image unauthorized"), { status: 401 });
            }
            return response;
        }, () => this.authenticate());
    }
}

interface NestedItem {
    itemId: string;
    name?: string;
    subItems?: NestedItem[];
    playable?: boolean;
    episode?: number;
}
