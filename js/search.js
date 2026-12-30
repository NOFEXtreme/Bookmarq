"use strict";

const searchWord = /[\p{L}\p{M}\p{N}]+/gu;
const wordStart = /^[\p{L}\p{M}\p{N}]/u;
const wordEnd = /[\p{L}\p{M}\p{N}]$/u;
const wholeWord = /^[\p{L}\p{M}\p{N}]+$/u;
const phraseWord = /^[\p{L}\p{M}\p{N}]+(?:'[\p{L}\p{M}\p{N}]+)*$/u;
const joinedStart = /^[\p{Pd}_./\\][\p{L}\p{M}\p{N}]/u;
const joinedEnd = /[\p{L}\p{M}\p{N}][\p{Pd}_./\\]$/u;
const searchLimit = 10;
const layoutPartLimit = 7;
const matchMethod = {literal: 0, folded: 1, spaced: 2, roman: 3, layout: 4, typo: 5};
const matchRankStep = 2 * (matchMethod.typo + 1);
const bestTypoRank = 2 * matchRankStep + methodRank(matchMethod.typo);
const exactUrlRank = -1;
const accents = {"ß": "ss", "œ": "oe", "æ": "ae", "’": "'", "ʼ": "'", "\u00a0": " ", "\u202f": " "};
const latin = /\p{Script=Latin}/u;
const romanLetters = {
    а: "a", б: "b", в: "v", г: "g", ґ: "g", д: "d", е: "e", ё: "e", є: "ye", ж: "zh", з: "z",
    и: "i", і: "i", ї: "yi", й: "y", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
    с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh", щ: "shch",
    ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya"
};
const cyrillicLetters = new RegExp("[" + Object.keys(romanLetters).join("") + "]", "gu");

// Physical positions from the Windows layout tables, ordered by Base, Shift, AltGr, Shift+AltGr.
const keyboardLayouts = [
    // United States
    "`1234567890-=qwertyuiop[]\\asdfghjkl;'\\zxcvbnm,./" +
    "~!@#$%^&*()_+QWERTYUIOP{}|ASDFGHJKL:\"|ZXCVBNM<>?",
    // United Kingdom
    "`1234567890-=qwertyuiop[]#asdfghjkl;'\\zxcvbnm,./" +
    "¬!\"£$%^&*()_+QWERTYUIOP{}~ASDFGHJKL:@|ZXCVBNM<>?" +
    "¦   €          é   úíó   \\á                     " +
    "               É   ÚÍÓ   |Á                     ",
    // German
    " 1234567890ß qwertzuiopü+#asdfghjklöä<yxcvbnm,.-" +
    "°!\"§$%&/()=? QWERTZUIOPÜ*'ASDFGHJKLÖÄ>YXCVBNM;:_" +
    "  ²³   {[]}\\ @ €        ~            |      µ   " +
    "           ẞ                                    ",
    // Swiss German
    "§1234567890' qwertzuiopü $asdfghjklöä<yxcvbnm,.-" +
    "°+\"*ç%&/()=? QWERTZUIOPè!£ASDFGHJKLéà>YXCVBNM;:_" +
    " ¦@#°§¬|¢      €       []}          {\\          ",
    // French (AZERTY)
    "²&é\"'(-è_çà)=azertyuiop $*qsdfghjklmù<wxcvbn,;:!" +
    " 1234567890°+AZERTYUIOP £µQSDFGHJKLM%>WXCVBN?./§" +
    "   #{[| \\^@]}  €        ¤                       ",
    // French (Standard, AZERTY)
    "@àéèê()‘’«»' azertyuiop-+*qsdfghjklm/<wxcvbn.,:;" +
    "#1234567890\" AZERTYUIOP–±½QSDFGHJKLM\\>WXCVBN?!…=" +
    " §  &[] _“”° æ£€®{}ù œ%−†×θß$     |∞÷⩽ʒ©ç   ¿¡·≃" +
    " ÀÉÈÊ   —‹›  Æ   ™ Ù Œ‰‑‡¼ϴẞ        √⩾Ʒ Ç      ≠",
    // Canadian French
    "#1234567890-=qwertyuiop  <asdfghjkl; «zxcvbnm,.é" +
    "|!\"/$%?&*()_+QWERTYUIOP  >ASDFGHJKL: »ZXCVBNM'.É" +
    "\\±@£¢¤¬¦²³¼½¾  €     §¶[]}         ~{°      µ¯­ ",
    // Swiss French
    "§1234567890' qwertzuiopè $asdfghjkléà<yxcvbnm,.-" +
    "°+\"*ç%&/()=? QWERTZUIOPü!£ASDFGHJKLöä>YXCVBNM;:_" +
    " ¦@#°§¬|¢      €       []}          {\\          ",
    // Italian
    "\\1234567890'ìqwertyuiopè+ùasdfghjklòà<zxcvbnm,.-" +
    "|!\"£$%&/()=?^QWERTYUIOPé*§ASDFGHJKLç°>ZXCVBNM;:_" +
    "     €         €       []          @#           " +
    "                       {}                       ",
    // Russian
    "ё1234567890-=йцукенгшщзхъ\\фывапролджэ\\ячсмитьбю." +
    "Ё!\"№;%:?*()_+ЙЦУКЕНГШЩЗХЪ/ФЫВАПРОЛДЖЭ/ЯЧСМИТЬБЮ," +
    "        ₽                                       ",
    // Ukrainian
    "ё1234567890-=йцукенгшщзхї\\фівапролджєґячсмитьбю." +
    "Ё!\"№;%:?*()_+ЙЦУКЕНГШЩЗХЇ/ФІВАПРОЛДЖЄҐЯЧСМИТЬБЮ," +
    "                   ґ                            " +
    "                   Ґ                            ",
    // Ukrainian (Enhanced)
    "'1234567890-=йцукенгшщзхї\\фівапролджєґячсмитьбю." +
    "₴!\"№;%:?*()_+ЙЦУКЕНГШЩЗХЇ/ФІВАПРОЛДЖЄҐЯЧСМИТЬБЮ," +
    "                   ґ                            " +
    "                   Ґ                            ",
    // Hebrew (Standard, base keys)
    ";1234567890-=/'קראטוןםפ][\\שדגכעיחלךף,\\זסבהנמצתץ."
];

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
    return text.replace(cyrillicLetters, letter => romanLetters[letter]);
}

function searchText(text) {
    const literal = foldSearch(text);
    return {text, literal, loose: foldAccents(literal)};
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

function methodRank(method, startsWord = true) {
    // Even a direct URL path prefix (quality 5) outranks guesses and matches inside words.
    const direct = startsWord && method <= matchMethod.spaced;
    return (direct ? 0 : 6 * matchRankStep) + method * 2;
}

function matchRank(text, start, end, singleWord, address, method) {
    const left = start === 0 || !wordEnd.test(text.slice(Math.max(0, start - 2), start));
    const prefix = start === 0 || left && wordStart.test(text.slice(start, start + 2));
    const penalty = methodRank(method, prefix) + Number(address);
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
    if (best && best.rank <= methodRank(method) + Number(address)) return best;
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

function keyboardMappings(query, symbolsOnly) {
    const chars = [...query];
    const mappings = new Set();

    function convert(source, positions) {
        for (const keys of keyboardLayouts) {
            mappings.add(chars.map((char, i) => {
                const position = positions[i];
                if (position < 0) return char;
                // Caps Lock can produce uppercase input for a layout with only base keys.
                const key = keys[position] ?? keys[source.indexOf(char.toLowerCase())];
                return key && key !== " " ? key : char;
            }).join(""));
        }
    }

    for (const source of keyboardLayouts) {
        const positions = chars.map(char => char === " " ? -1 : source.indexOf(char));
        if (!symbolsOnly && !positions.some((pos, i) => pos >= 0 && /\p{L}/u.test(chars[i]))) continue;
        convert(source, positions);
        // Some layouts put the same symbol on two keys (e.g. Russian backslash).
        const other = positions.map((pos, i) => pos < 0 ? pos : source.lastIndexOf(chars[i]));
        if (other.some((pos, i) => pos !== positions[i])) convert(source, other);
    }
    mappings.delete(query);
    return mappings;
}

function layoutParts(query) {
    // Limit mixed-layout expansion per phrase or URL field. The full mapping is always tried.
    const parts = [];
    let start = 0;
    let fields = 1, words = 0;
    const boundaries = /(:\/\/|[?&][\w.-]+=)|[\s\p{Pd}_]+|[./\\?#&=]|$/gu;
    for (const match of query.matchAll(boundaries)) {
        const [separator, field] = match;
        if (++words > layoutPartLimit || fields > layoutPartLimit) return [];
        parts.push({start, end: match.index, separator});
        start = match.index + separator.length;
        if (field) {
            fields++;
            words = 0;
        }
    }
    return parts;
}

function layoutQueries(query) {
    query = query.normalize("NFC");
    const symbolsOnly = !/\p{L}/u.test(query);
    if (query.length < 2 || (symbolsOnly && /[\p{N}\s]/u.test(query))) return [];
    // Even an entire word can be punctuation in the source layout (e.g. ]] → її).
    const valid = symbolsOnly ? /^\p{L}{2,}$/u : /\p{L}.*\p{L}/u;
    const variants = new Set();

    function add(value) {
        if (valid.test(value)) variants.add(foldAccents(foldSearch(value)));
    }

    const parts = symbolsOnly ? [] : layoutParts(query);
    for (const mapped of keyboardMappings(query, symbolsOnly)) {
        add(mapped);
        if (parts.length < 2) continue;
        // Correct one word at a time, or all words while preserving the original separators.
        let words = "";
        for (const [i, part] of parts.entries()) {
            const start = part.start;
            words += mapped.slice(start, part.end) + part.separator;
            for (let j = i; j < parts.length; j++) {
                const {end, separator} = parts[j];
                const word = mapped.slice(start, end);
                if (word !== query.slice(start, end)) add(query.slice(0, start) + word + query.slice(end));
                // A separator can also be a letter inside a word, e.g. Hebrew / is English Q.
                if (separator.length !== 1 || separator === mapped[end]) break;
            }
        }
        add(words);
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
    if (/^[\x00-\x7f]*$/.test(text)) return range;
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

function literalMatcher({literal, loose}, encoded) {
    const words = loose.length <= 512 ? loose.split(/[\s\p{Pd}]+/u) : [];
    const separate = words.length === 1 && loose.length >= 5;
    const phrase = (words.length > 1 || separate) && words.every(word => phraseWord.test(word))
        ? new RegExp((separate ? [...loose] : words).join("[\\s\\p{Pd}]*"), "gu") : null;
    return (text, address) => {
        let best = rankedSubstring(text.literal, literal, address, matchMethod.literal);
        if (address && encoded) best = rankedSubstring(text.literal, encoded, true, matchMethod.literal, best);
        if (text.loose !== text.literal || loose !== literal) {
            best = rankedSubstring(text.loose, loose, address, matchMethod.folded, best);
        }
        if (!phrase || best && best.rank < (address ? 1 : 2 * matchRankStep) + methodRank(matchMethod.spaced)) {
            return best;
        }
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
        fromCyrillic && loose.match(cyrillicLetters).length < 2) return null;
    const fromLatin = latin.test(loose);
    return (text, address) => {
        const romanized = text.loose.search(cyrillicLetters) >= 0;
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
    const encoded = canonicalAddress(query);
    const searchEscapes = query.includes("%") || encoded.includes("%");
    const literal = literalMatcher(prepared, encoded);
    const transforms = query.length > 512 ? [] : [
        {minimum: methodRank(matchMethod.roman), find: transliterationMatcher(prepared.loose)},
        {minimum: methodRank(matchMethod.layout), find: layoutMatcher(query)},
        {minimum: bestTypoRank, find: fuzzyMatcher(prepared.loose)}
    ].filter(({find}) => find);

    function findMatch(text, address, cutoff) {
        let best = literal(text, address);
        for (const {minimum, find} of transforms) {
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
            // An ordinary query must not match the hex bytes of a decoded character.
            const limit = Math.min(best?.rank ?? Infinity, cutoff);
            const savedAddress = !decoded || searchEscapes ? findMatch(saved, true, limit) : null;
            const decodedAddress = decoded && findMatch(decoded, true, limit);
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
    for (const match of matches) {
        match.range = originalRange(match.text, match.range, match.loose, match.romanized);
    }
    return matches;
}
