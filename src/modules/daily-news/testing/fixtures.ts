/**
 * Feed fixtures for the daily-news collection tests.
 *
 * They are static strings, like the parser tests' inline feeds: no network, no
 * clock, and the Devanagari examples are genuine UTF-8 text rather than
 * transliteration.
 */

export const ROBOTS_ALLOW = "User-agent: *\nAllow: /\n";

/** RSS 2.0 with CDATA, a tracking-parameter link, extra whitespace and a date. */
export const RSS_ENGLISH = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
  <channel>
    <title>Example World</title>
    <link>https://news.example.com/</link>
    <item>
      <title>
        Nepal and India sign a new   power trade agreement
      </title>
      <link>https://news.example.com/world/power-deal?utm_source=rss&amp;utm_medium=feed#top</link>
      <description><![CDATA[<p>The two governments signed the deal on Friday. It covers 10,000 megawatts over ten years.</p>]]></description>
      <pubDate>Fri, 04 Dec 2026 06:00:00 GMT</pubDate>
      <category>World</category>
      <guid isPermaLink="false">world-101</guid>
    </item>
    <item>
      <title>Nepal and India agree on a cross-border rail link</title>
      <link>https://news.example.com/world/rail-link</link>
      <description></description>
    </item>
  </channel>
</rss>`;

/** Atom 1.0 with separate self and alternate links. */
export const ATOM_ENGLISH = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Example Tech</title>
  <entry>
    <title>New open model claims faster inference</title>
    <link rel="self" href="https://tech.example.org/feed/entry/1"/>
    <link rel="alternate" href="https://tech.example.org/ai/open-model"/>
    <id>tag:tech.example.org,2026:1</id>
    <published>2026-12-04T09:30:00Z</published>
    <updated>2026-12-04T10:00:00Z</updated>
    <summary>A research lab published the weights and a short technical report.</summary>
  </entry>
</feed>`;

/** Nepali RSS feed: Devanagari headlines, danda sentence endings, +0545 date. */
export const RSS_NEPALI = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>उदाहरण नेपाली</title>
    <link>https://ne.example.com/</link>
    <item>
      <title>सरकारले नयाँ बजेट ल्याउने तयारी सुरु गरेको छ</title>
      <link>https://ne.example.com/news/budget</link>
      <description><![CDATA[अर्थ मन्त्रालयले आगामी आर्थिक वर्षको बजेट तयारी सुरु गरेको छ। यसले पूर्वाधारमा जोड दिनेछ।]]></description>
      <pubDate>Fri, 04 Dec 2026 07:15:00 +0545</pubDate>
    </item>
    <item>
      <title>राष्ट्रिय सभामा आज महत्वपूर्ण विधेयक पेस हुँदै</title>
      <link>https://ne.example.com/news/bill</link>
    </item>
  </channel>
</rss>`;

/** Entries with no publication date at all. */
export const RSS_MISSING_DATES = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>No dates here</title>
    <item>
      <title>City opens a new pedestrian bridge</title>
      <link>https://news.example.com/local/bridge</link>
      <description>The bridge connects two neighbourhoods.</description>
    </item>
  </channel>
</rss>`;

/** The same article published twice with different tracking parameters. */
export const RSS_DUPLICATES = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Duplicate entries</title>
    <item>
      <title>Parliament passes the annual budget</title>
      <link>https://news.example.com/politics/budget?utm_source=rss</link>
      <pubDate>Fri, 04 Dec 2026 06:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Parliament passes the annual budget</title>
      <link>https://news.example.com/politics/budget?fbclid=abc123</link>
      <pubDate>Fri, 04 Dec 2026 06:05:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;

/** One safe link and four links that must never be fetched. */
export const RSS_UNSAFE_LINKS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Unsafe links</title>
    <item>
      <title>A normal public news article</title>
      <link>https://news.example.com/safe/story</link>
    </item>
    <item>
      <title>Loopback link in a feed</title>
      <link>http://127.0.0.1/private</link>
    </item>
    <item>
      <title>Localhost link in a feed</title>
      <link>http://localhost/admin</link>
    </item>
    <item>
      <title>Local file link in a feed</title>
      <link>file:///etc/passwd</link>
    </item>
    <item>
      <title>Cloud metadata link in a feed</title>
      <link>http://169.254.169.254/latest/meta-data</link>
    </item>
  </channel>
</rss>`;

/** Missing title, too-short title, missing link, unparseable date, valid entry. */
export const RSS_INVALID_METADATA = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Invalid metadata</title>
    <item>
      <title>   </title>
      <link>https://news.example.com/no-title</link>
    </item>
    <item>
      <title>Hi</title>
      <link>https://news.example.com/too-short</link>
    </item>
    <item>
      <title>A headline with no article link at all</title>
    </item>
    <item>
      <title>Story with an unparseable publication date</title>
      <link>https://news.example.com/bad-date</link>
      <pubDate>not a real date</pubDate>
    </item>
    <item>
      <title>A complete and valid story entry</title>
      <link>https://news.example.com/valid</link>
      <pubDate>Fri, 04 Dec 2026 06:00:00 GMT</pubDate>
    </item>
  </channel>
</rss>`;

/** An HTML error page served where a feed was expected. */
export const HTML_PAGE = "<!doctype html><html><body><h1>404 — not found</h1></body></html>";

/** A feed cut off mid-entry: the complete entry must survive. */
export const RSS_TRUNCATED = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Truncated feed</title>
    <item>
      <title>A complete story that stays</title>
      <link>https://news.example.com/complete</link>
      <pubDate>Fri, 04 Dec 2026 06:00:00 GMT</pubDate>
    </item>
    <item>
      <title>Half an entry with no closing tags
`;
