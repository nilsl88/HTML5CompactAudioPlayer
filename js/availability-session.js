import { scanSources } from "./availability.js?v=25";
import { buildSources } from "./source-selection.js?v=25";

class BookSources {
  constructor(languages, audio, cache) {
    this.languages = languages;
    this.audio = audio;
    this.cache = cache;
    this.byLanguage = new Map();
    this.played = new Set();
  }

  keys() { return Object.keys(this.languages); }

  get(code) {
    if (this.byLanguage.has(code)) return this.byLanguage.get(code);
    if (!Object.hasOwn(this.languages, code)) return [];
    const sources = buildSources(this.languages[code], this.audio);
    for (const source of sources) {
      if (!this.played.has(source.url) && this.cache.hasPlayed(source.url)) this.confirmAvailable(source.url);
      source.availability = this.played.has(source.url) ? "available" : this.cache.readProbe(code, source.id, source.url);
    }
    this.byLanguage.set(code, sources);
    return sources;
  }

  confirmAvailable(url) {
    if (this.played.has(url)) return;
    this.played.add(url);
    for (const sources of this.byLanguage.values()) {
      for (const source of sources) if (source.url === url) source.availability = "available";
    }
  }

  recordPlayback(language, source) {
    this.cache.recordPlayback(source.url, language, source.id);
    this.confirmAvailable(source.url);
  }

  recordProbe(language, source, availability) {
    this.cache.recordProbe(language, source.id, availability, source.url);
    if (this.played.has(source.url)) return false;
    if (this.cache.hasPlayed(source.url)) this.confirmAvailable(source.url);
    else source.availability = availability;
    return true;
  }
}

export class AvailabilitySession {
  constructor({ window, fetchImpl, isOnline, openCache, onChange, onError }) {
    this.window = window;
    this.isOnline = isOnline;
    this.fetchImpl = fetchImpl;
    this.openCache = openCache;
    this.onChange = onChange;
    this.onError = onError;
    this.pendingProbes = new Map();
    this.selectLanguage("");
  }

  prepareBook(book, audio) {
    return new BookSources(book.languages, audio, this.openCache(book.id, book.cacheVersion));
  }

  setBook(sources) {
    this.selectLanguage("");
    this.pendingProbes.clear();
    this.sources = sources;
  }

  markPlayed(source) {
    if (!this.language || !source) return;
    this.sources.recordPlayback(this.language, source);
  }

  cancel() {
    this.cancelIdle?.();
    this.cancelIdle = null;
    this.controller?.abort();
    this.controller = null;
  }

  selectLanguage(language) {
    if (language !== this.language) this.urgent = false;
    this.language = language;
    this.waitForChapters();
  }

  waitForChapters() {
    this.waiting = true;
    this.cancel();
  }

  chaptersSettled() {
    this.waiting = false;
    this.request();
  }

  request({ immediate = false, refresh = false } = {}) {
    if (refresh) {
      this.pendingProbes.delete(this.language);
      this.cancel();
    }
    if (!this.language || !this.isOnline() || this.pendingProbes.get(this.language)?.size === 0 || this.controller) return;
    this.urgent ||= immediate;
    if (this.waiting) return;
    if (this.urgent) {
      this.cancelIdle?.();
      void this.scan();
    } else if (!this.cancelIdle) {
      const run = () => { void this.scan(); };
      if (this.window.requestIdleCallback && this.window.cancelIdleCallback) {
        const id = this.window.requestIdleCallback(run, { timeout: 3000 });
        this.cancelIdle = () => this.window.cancelIdleCallback(id);
      } else {
        const id = setTimeout(run, 1500);
        this.cancelIdle = () => clearTimeout(id);
      }
    }
  }

  async scan() {
    this.cancelIdle = null;
    this.urgent = false;
    if (!this.isOnline()) return;
    const controller = new AbortController();
    this.controller = controller;
    const language = this.language;
    const pending = this.pendingProbes.get(language);
    const bookSources = this.sources;
    const sources = bookSources.get(language).filter((source) => !bookSources.played.has(source.url) && (!pending || pending.has(source.id)));
    try {
      const results = await scanSources(sources, {
        signal: controller.signal, fetchImpl: this.fetchImpl,
        onResult: (result, index) => {
          if (bookSources.recordProbe(language, sources[index], result.availability)) this.onChange();
        },
      });
      if (!controller.signal.aborted) {
        const unresolved = results.filter((source) => source.availability === "unknown" && !bookSources.played.has(source.url));
        this.pendingProbes.set(language, new Set(unresolved.map((source) => source.id)));
      }
    } catch (error) {
      if (!controller.signal.aborted) this.onError(error);
    } finally {
      if (this.controller === controller) this.controller = null;
    }
  }
}
