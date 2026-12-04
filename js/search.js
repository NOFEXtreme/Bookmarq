"use strict";

const searchWord = /[\p{L}\p{M}\p{N}]+/gu;
const wordStart = /^[\p{L}\p{M}\p{N}]/u;
const wordEnd = /[\p{L}\p{M}\p{N}]$/u;
const wholeWord = /^[\p{L}\p{M}\p{N}]+$/u;
const joinedStart = /^[\p{Pd}_./\\][\p{L}\p{M}\p{N}]/u;
const joinedEnd = /[\p{L}\p{M}\p{N}][\p{Pd}_./\\]$/u;
const searchLimit = 10;
const matchMethod = {literal: 0, folded: 1, spaced: 2, roman: 3, layout: 4, typo: 5};
const matchRankStep = 2 * (matchMethod.typo + 1);
const bestTypoRank = 2 * matchRankStep + matchMethod.typo * 2;
const exactUrlRank = -1;
const accents = {"ß": "ss", "œ": "oe", "æ": "ae", "’": "'", "ʼ": "'", "\u00a0": " ", "\u202f": " "};
const cyrillic = /[а-яёєіїґ]/u;
const latin = /\p{Script=Latin}/u;
const romanLetters = {
    а: "a", б: "b", в: "v", г: "g", ґ: "g", д: "d", е: "e", ё: "e", є: "ye", ж: "zh", з: "z",
    и: "i", і: "i", ї: "yi", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
    с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
    ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya"
};
let keyPositions;
let searchSegments;
let searchCache;

function foldSearch(text) {
    const folded = text.toLowerCase();
    return /[^\x00-\x7f]/.test(folded) ? folded.normalize("NFC").replaceAll("ς", "σ") : folded;
}

function foldAccents(text) {
    if (!/[^\x00-\x7f]/.test(text)) return text;
    return text.normalize("NFD")
        .replace(/(\p{Script=Latin})\p{M}+|(\p{Script=Cyrillic})\u0301|(е)\u0308|[ßœæ’ʼ\u00a0\u202f]/gu,
            (match, latin, cyrillic, yo) => latin || cyrillic || yo || accents[match])
        .normalize("NFC");
}

function romanize(text) {
    return text.replace(/[а-яёєіїґ]/gu, letter => romanLetters[letter]);
}

function clearSearchCache() {
    searchCache = undefined;
}

function* searchLinks(tree) {
    const levels = [tree.values()];
    while (levels.length) {
        const {value: node, done} = levels.at(-1).next();
        if (done) levels.pop();
        else if (node.url) yield node;
        else if (node.children?.length) levels.push(node.children.values());
    }
}

function searchText(text) {
    const literal = foldSearch(text);
    return {text, literal, loose: foldAccents(literal)};
}

function* searchEntries(tree) {
    if (searchCache?.tree !== tree) searchCache = {tree, entries: [], source: searchLinks(tree)};
    const {entries, source} = searchCache;
    // Keep the iterator resumable when a search fills its result list early.
    for (let i = 0; ; i++) {
        if (i === entries.length) {
            const {value: node, done} = source.next();
            if (done) return;
            let decoded;
            if (node.url.includes("%")) {
                try {
                    const url = decodeURI(node.url);
                    if (url !== node.url) decoded = searchText(url);
                } catch { /* A malformed escape does not change the saved address. */
                }
            }
            entries.push({
                node, title: searchText((node.title || "").trimStart()), saved: searchText(node.url),
                decoded
            });
        }
        yield entries[i];
    }
}

function matchRank(text, start, end, singleWord, address, method) {
    const penalty = method * 2 + Number(address);
    if (start === 0 && end === text.length && method !== matchMethod.spaced && method !== matchMethod.typo) {
        return penalty;
    }
    const authority = address
        ? /^[a-z][a-z\d+.-]*:\/\/(?:[^/?#@]*@)?(?:www\.)?(\[[^\]]+]|[^:/?#]+)/.exec(text)
        : null;
    const hostEnd = authority?.[0].length || 0;
    const hostStart = hostEnd - (authority?.[1].length || 0);
    const inHost = authority && start >= hostStart && end <= hostEnd;
    if (inHost && start === hostStart && end === hostEnd && method !== matchMethod.typo) return penalty;
    const left = !wordEnd.test(text.slice(Math.max(0, start - 2), start));
    const right = !wordStart.test(text.slice(end, end + 2));
    if (method === matchMethod.layout && end - start < 5 && (!left || end - start < 3 && !right)) return Infinity;
    let quality = left ? 4 : 5;
    if (left && right) {
        const joined = singleWord && !address &&
            (joinedEnd.test(text.slice(Math.max(0, start - 4), start)) || joinedStart.test(text.slice(end, end + 4)));
        quality = joined ? 3 : 2;
    }
    if (address && !inHost) quality++;
    return quality * matchRankStep + penalty;
}

function compareMatches(first, second) {
    return first.rank - second.rank || first.range[0] - second.range[0];
}

function betterMatch(best, match) {
    return match && (!best || compareMatches(match, best) < 0) ? match : best;
}

function rankedSubstring(text, query, address, method, best) {
    if (best && best.rank <= method * 2 + Number(address)) return best;
    const scheme = method === matchMethod.layout && address && !query.includes("://") ? text.indexOf("://") : -1;
    const first = text.indexOf(query, scheme < 0 ? 0 : scheme + 3);
    if (first < 0) return best;
    const single = wholeWord.test(query);
    for (let start = first; start >= 0; start = text.indexOf(query, start + 1)) {
        const end = start + query.length;
        const rank = matchRank(text, start, end, single, address, method);
        if (rank !== Infinity) {
            best = betterMatch(best, {range: [start, end], rank, loose: method !== matchMethod.literal});
        }
        if (start === 0 && end === text.length) break;
    }
    return best;
}

function normalizeUrlEscapes(url) {
    return url.replace(/%[\da-f]{2}/gi, escape => escape.toUpperCase());
}

function canonicalAddress(query) {
    if (!/[^\x00-\x7f]/.test(query) || /\s/u.test(query) || !/[.。．｡]/u.test(query)) return "";
    const scheme = /^https?:\/\//i.test(query);
    const url = URL.parse(scheme ? query : `https://${query}`)?.href;
    return url ? foldSearch(scheme ? url : url.slice(8, /[/?#]/u.test(query) ? undefined : -1)) : "";
}

function layoutQueries(query) {
    query = query.normalize("NFC");
    if ((query.match(/\p{L}/gu) || []).length < 2) return [];
    const mixed = /\p{Script=Latin}/u.test(query) && /\p{Script=Cyrillic}/u.test(query);
    const parts = mixed ? query.split(/(\s+)/u) : [query];
    const address = /[./]/.test(query) && !/\s/u.test(query);
    const chars = parts.map(part => [...part]);
    keyPositions ||= keyboardLayouts.map(keys => {
        const positions = new Map();
        for (let i = 0; i < keys.length; i++) {
            if (keys[i] !== " " && !positions.has(keys[i])) positions.set(keys[i], i);
        }
        return positions;
    });
    const variants = new Set();
    for (const source of keyPositions) {
        const positions = chars.map(part => part.map(char => source.get(char)));
        if (!positions.some((part, i) => part.some((position, j) =>
            position !== undefined && /\p{L}/u.test(chars[i][j])))) continue;
        for (const keys of keyboardLayouts) {
            let changed = false;
            const converted = chars.map((part, i) => part.map((char, j) => {
                const key = keys[positions[i][j]];
                if (!key || key === " " || key === char) return char;
                changed ||= address || /\p{L}/u.test(char) || /\p{L}/u.test(key);
                return key;
            }).join(""));
            if (!changed) continue;
            variants.add(foldAccents(foldSearch(converted.join(""))));
            if (!mixed || parts.length > 13) continue;
            for (const [i, part] of converted.entries()) {
                if (part === parts[i] || !/\p{L}/u.test(parts[i])) continue;
                const phrase = parts.slice(0, i).join("") + part + parts.slice(i + 1).join("");
                variants.add(foldAccents(foldSearch(phrase)));
            }
        }
    }
    variants.delete(foldAccents(foldSearch(query)));
    return [...variants];
}

function oneEdit(first, second) {
    if (Math.abs(first.length - second.length) > 1) return false;
    if (first.length > second.length) [first, second] = [second, first];
    let index = 0;
    while (index < first.length && first[index] === second[index]) index++;
    if (first.length !== second.length) {
        while (index < first.length && first[index] === second[index + 1]) index++;
        return index === first.length;
    }
    if (index === first.length) return false;
    if (first[index] === second[index + 1] && first[index + 1] === second[index]) index++;
    while (++index < first.length && first[index] === second[index]) {
    }
    return index === first.length;
}

function fuzzyWords(query) {
    return [...query.matchAll(searchWord)].map(([word]) => {
        const letters = [...word];
        return {word, letters, editable: letters.length >= 4 && /\p{L}/u.test(word)};
    });
}

function fuzzyMatch(text, words, address) {
    const prefix = address ? text.match(/^[a-z][a-z\d+.-]*:\/\/(?:www\.)?/)?.[0].length || 0 : 0;
    const tokens = [...text.matchAll(searchWord)];
    let best;
    for (let start = 0; start + words.length <= tokens.length; start++) {
        let edited = false;
        const matches = words.every(({word, letters, editable}, index) => {
            const token = tokens[start + index];
            const candidate = token[0];
            if (candidate === word) return true;
            if (edited || !editable || Math.abs(candidate.length - word.length) > 2 ||
                (address && (token.index < prefix || candidate.length < 4)) ||
                !oneEdit(letters, [...candidate])) return false;
            edited = true;
            return true;
        });
        if (matches && edited) {
            const last = tokens[start + words.length - 1];
            const range = [tokens[start].index, last.index + last[0].length];
            const rank = matchRank(text, ...range, words.length === 1, address, matchMethod.typo);
            best = betterMatch(best, {range, rank, loose: true});
            if (rank === bestTypoRank + Number(address)) break;
        }
    }
    return best;
}

function originalRange(text, range, loose, romanized) {
    if (/^[\x00-\x7f]*$/.test(text)) return range.slice(0, 2);
    const [start, end] = range;
    let from = 0;
    let offset = 0;
    searchSegments ||= new Intl.Segmenter();
    for (const {segment, index} of searchSegments.segment(text)) {
        let folded = foldSearch(segment);
        if (loose) folded = foldAccents(folded);
        if (romanized) folded = romanize(folded);
        if (offset >= end && folded.length) return [from, index];
        const last = offset + folded.length;
        if (offset <= start && last > start) from = index;
        offset = last;
    }
    return [from, text.length];
}

function literalMatcher({text: query, literal, loose}) {
    const encoded = canonicalAddress(query);
    const words = loose.length <= 512 ? loose.split(/[\s\p{Pd}]+/u) : [];
    const separate = words.length === 1 && loose.length >= 5;
    const phrase = (words.length > 1 || separate) &&
    words.every(word => /^[\p{L}\p{M}\p{N}]+(?:'[\p{L}\p{M}\p{N}]+)*$/u.test(word))
        ? new RegExp((separate ? [...loose] : words).join("[\\s\\p{Pd}]*"), "gu") : null;
    return (text, address) => {
        let best = rankedSubstring(text.literal, literal, address, matchMethod.literal);
        if (address && encoded) best = rankedSubstring(text.literal, encoded, true, matchMethod.literal, best);
        if (text.loose !== text.literal || loose !== literal) {
            best = rankedSubstring(text.loose, loose, address, matchMethod.folded, best);
        }
        if (!phrase || best && best.rank < (address ? 1 : 2 * matchRankStep) + matchMethod.spaced * 2) return best;
        for (const {0: found, index} of text.loose.matchAll(phrase)) {
            const end = index + found.length;
            const rank = matchRank(text.loose, index, end, false, address, matchMethod.spaced);
            if (separate && rank >= 4 * matchRankStep) continue;
            best = betterMatch(best, {range: [index, end], rank, loose: true});
        }
        return best;
    };
}

function transliterationMatcher(loose) {
    const needle = romanize(loose);
    const fromCyrillic = needle !== loose;
    if ((needle.match(/\p{Script=Latin}/gu) || []).length < 2 ||
        fromCyrillic && loose.match(/[а-яёєіїґ]/gu).length < 2) return null;
    const fromLatin = latin.test(loose);
    return (text, address) => {
        const romanized = cyrillic.test(text.loose);
        if (!romanized && !fromCyrillic || !fromLatin && !latin.test(text.loose)) return null;
        const value = romanized ? romanize(text.loose) : text.loose;
        const match = rankedSubstring(value, needle, address, matchMethod.roman);
        if (match) match.romanized = romanized;
        return match;
    };
}

function layoutMatcher(query) {
    const variants = layoutQueries(query);
    if (!variants.length) return null;
    const entries = variants.map(text => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
    const potential = new RegExp(entries.join("|"), "u");
    return (text, address) => {
        if (!potential.test(text.loose)) return null;
        let best;
        for (const variant of variants) {
            best = rankedSubstring(text.loose, variant, address, matchMethod.layout, best);
        }
        return best;
    };
}

function fuzzyMatcher(loose) {
    const words = fuzzyWords(loose);
    const letters = words.find(word => word.editable)?.letters;
    if (!letters) return null;
    // One edit, including a transposition, leaves at least one of the three parts intact.
    const step = Math.floor(letters.length / 3);
    const parts = [letters.slice(0, step), letters.slice(step, 2 * step), letters.slice(2 * step)]
        .map(part => part.join(""));
    return (text, address) => {
        if (!parts.some(part => text.loose.includes(part))) return null;
        return fuzzyMatch(text.loose, words, address);
    };
}

async function searchBookmarks(tree, query, current) {
    query = query.trim();
    if (!query) return [];
    if (current && !current()) return null;
    const prepared = searchText(query);
    const parsedUrl = /^[a-z][a-z\d+.-]*:\/\//i.test(query) ? URL.parse(query)?.href : undefined;
    const url = parsedUrl && normalizeUrlEscapes(parsedUrl);
    const escaped = url?.includes("%");
    const literal = literalMatcher(prepared);
    const transforms = query.length > 512 ? [] : [
        [matchMethod.roman * 2, transliterationMatcher(prepared.loose)],
        [matchMethod.layout * 2, layoutMatcher(query)],
        [bestTypoRank, fuzzyMatcher(prepared.loose)]
    ].filter(([, find]) => find);

    function findMatch(text, address, cutoff) {
        let best = literal(text, address);
        for (const [minimum, find] of transforms) {
            if (Math.min(best?.rank ?? Infinity, cutoff) < minimum + Number(address)) break;
            best = betterMatch(best, find(text, address));
        }
        return best;
    }

    const matches = [];
    let count = 0;
    let deadline = performance.now() + 8;
    for (const {node, title, saved, decoded} of searchEntries(tree)) {
        if (current && ++count % 128 === 0 && performance.now() >= deadline) {
            await scheduler.yield();
            if (!current()) return null;
            deadline = performance.now() + 8;
        }
        const last = matches.length === searchLimit ? matches.at(-1) : null;
        const cutoff = last?.rank ?? Infinity;
        // Chrome already returns serialized bookmark URLs.
        const exact = url && url === (escaped ? normalizeUrlEscapes(node.url) : node.url);
        let entry = exact ? saved : title;
        let best = exact ? {rank: exactUrlRank, range: [0, saved.literal.length]} : findMatch(title, false, cutoff);
        if (!exact && best?.rank !== 0) {
            const savedAddress = findMatch(saved, true, Math.min(best?.rank ?? Infinity, cutoff));
            const decodedAddress = decoded && findMatch(decoded, true, Math.min(best?.rank ?? Infinity, cutoff));
            const match = betterMatch(savedAddress, decodedAddress);
            if (match && betterMatch(best, match) === match) {
                best = match;
                entry = match === savedAddress ? saved : decoded;
            }
        }
        if (!best || last && compareMatches(best, last) >= 0) continue;
        const index = matches.findIndex(match => compareMatches(best, match) < 0);
        matches.splice(index < 0 ? matches.length : index, 0, {
            ...best, node, text: entry.text, address: entry !== title
        });
        if (matches.length > searchLimit) matches.pop();
        if (matches.length === searchLimit && matches.at(-1).rank === (url ? exactUrlRank : 0)) break;
    }
    return matches.map(match => ({
        ...match,
        range: originalRange(match.text, match.range, match.loose, match.romanized)
    }));
}

// Physical positions from the Windows layout tables, ordered by Base, Shift, AltGr, Shift+AltGr.
const keyboardLayouts = [
    "`1234567890-=qwertyuiop[]\\asdfghjkl;'\\zxcvbnm,./" +
    "~!@#$%^&*()_+QWERTYUIOP{}|ASDFGHJKL:\"|ZXCVBNM<>?",
    "`1234567890-=qwertyuiop[]#asdfghjkl;'\\zxcvbnm,./" +
    "¬!\"£$%^&*()_+QWERTYUIOP{}~ASDFGHJKL:@|ZXCVBNM<>?" +
    "¦   €          é   úíó   \\á                     " +
    "               É   ÚÍÓ   |Á                     ",
    " 1234567890ß qwertzuiopü+#asdfghjklöä<yxcvbnm,.-" +
    "°!\"§$%&/()=? QWERTZUIOPÜ*'ASDFGHJKLÖÄ>YXCVBNM;:_" +
    "  ²³   {[]}\\ @ €        ~            |      µ   " +
    "           ẞ                                    ",
    "§1234567890' qwertzuiopü $asdfghjklöä<yxcvbnm,.-" +
    "°+\"*ç%&/()=? QWERTZUIOPè!£ASDFGHJKLéà>YXCVBNM;:_" +
    " ¦@#°§¬|¢      €       []}          {\\          ",
    "²&é\"'(-è_çà)=azertyuiop $*qsdfghjklmù<wxcvbn,;:!" +
    " 1234567890°+AZERTYUIOP £µQSDFGHJKLM%>WXCVBN?./§" +
    "   #{[| \\^@]}  €        ¤                       ",
    "@àéèê()‘’«»' azertyuiop-+*qsdfghjklm/<wxcvbn.,:;" +
    "#1234567890\" AZERTYUIOP–±½QSDFGHJKLM\\>WXCVBN?!…=" +
    " §  &[] _“”° æ£€®{}ù œ%−†×θß$     |∞÷⩽ʒ©ç   ¿¡·≃" +
    " ÀÉÈÊ   —‹›  Æ   ™ Ù Œ‰‑‡¼ϴẞ        √⩾Ʒ Ç      ≠",
    "#1234567890-=qwertyuiop  <asdfghjkl; «zxcvbnm,.é" +
    "|!\"/$%?&*()_+QWERTYUIOP  >ASDFGHJKL: »ZXCVBNM'.É" +
    "\\±@£¢¤¬¦²³¼½¾  €     §¶[]}         ~{°      µ¯­ ",
    "§1234567890' qwertzuiopè $asdfghjkléà<yxcvbnm,.-" +
    "°+\"*ç%&/()=? QWERTZUIOPü!£ASDFGHJKLöä>YXCVBNM;:_" +
    " ¦@#°§¬|¢      €       []}          {\\          ",
    "\\1234567890'ìqwertyuiopè+ùasdfghjklòà<zxcvbnm,.-" +
    "|!\"£$%&/()=?^QWERTYUIOPé*§ASDFGHJKLç°>ZXCVBNM;:_" +
    "     €         €       []          @#           " +
    "                       {}                       ",
    "ё1234567890-=йцукенгшщзхъ\\фывапролджэ\\ячсмитьбю." +
    "Ё!\"№;%:?*()_+ЙЦУКЕНГШЩЗХЪ/ФЫВАПРОЛДЖЭ/ЯЧСМИТЬБЮ," +
    "        ₽                                       ",
    "ё1234567890-=йцукенгшщзхї\\фівапролджєґячсмитьбю." +
    "Ё!\"№;%:?*()_+ЙЦУКЕНГШЩЗХЇ/ФІВАПРОЛДЖЄҐЯЧСМИТЬБЮ," +
    "                   ґ                            " +
    "                   Ґ                            ",
    "'1234567890-=йцукенгшщзхї\\фівапролджєґячсмитьбю." +
    "₴!\"№;%:?*()_+ЙЦУКЕНГШЩЗХЇ/ФІВАПРОЛДЖЄҐЯЧСМИТЬБЮ," +
    "                   ґ                            " +
    "                   Ґ                            ",
];
