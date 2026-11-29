<?php
/**
 * AcademiQR — Open Graph meta tag server for social media crawlers
 *             + full SSR HTML for search engine bots
 *
 * Apache rewrites social crawler requests to this file, which fetches
 * collection data from Supabase and returns HTML with proper OG tags.
 * Search engine bots get a full HTML page with structured data.
 * Regular browsers get redirected to the SPA (public.html).
 *
 * Place in the web root alongside public.html.
 * Requires the .htaccess rewrite rules to route crawler traffic here.
 */

// Supabase config
$SUPABASE_URL = 'https://natzpfyxpuycsuuzbqrd.supabase.co';
$SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im5hdHpwZnl4cHV5Y3N1dXpicXJkIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NjA5NTExODQsImV4cCI6MjA3NjUyNzE4NH0.q06AAoHZrfS3-O7568VpikaOtn6qAlDyDM7VR6sgzeU';

/**
 * GET a Supabase REST path with the anon key. Returns the decoded JSON list,
 * or [] on network error, timeout (5 s), HTTP error or a non-list response.
 * Callers must rawurlencode() any value they put into $path.
 */
// Set when any lookup fails (timeout, network or HTTP error), so a temporary Supabase problem is
// answered with 503 ("try later") instead of a 404 + noindex that would drop live pages from search.
$supabaseFailed = false;

function supabase_get(string $path): array {
    global $SUPABASE_URL, $SUPABASE_ANON_KEY, $supabaseFailed;
    $ctx = stream_context_create(['http' => [
        'header'  => "apikey: $SUPABASE_ANON_KEY\r\nAuthorization: Bearer $SUPABASE_ANON_KEY",
        'timeout' => 5,
    ]]);
    $json = @file_get_contents("$SUPABASE_URL/rest/v1/$path", false, $ctx);
    if ($json === false) { $supabaseFailed = true; return []; }
    $data = json_decode($json, true);
    if (!is_array($data) || !array_is_list($data)) { $supabaseFailed = true; return []; }
    return $data;
}

/**
 * Active links of a collection with their display titles, resolved the same
 * way as public.js / shared/link-utils.js:
 *   title: custom_overrides.title > library source title (use_library_defaults)
 *          > own title > 'Untitled';  url: the item's own url.
 * Returns [['title' => string, 'url' => string], ...] in order_index order.
 */
function load_link_items(string $collectionId): array {
    $rows = supabase_get('link_items?select=id,url,title,is_active,source_link_id,use_library_defaults,custom_overrides,order_index'
        . '&list_id=eq.' . rawurlencode($collectionId) . '&order=order_index.asc');
    $rows = array_values(array_filter($rows, fn($l) => ($l['is_active'] ?? null) !== false));

    $sourceIds = [];
    foreach ($rows as $l) {
        if (!empty($l['use_library_defaults']) && !empty($l['source_link_id'])) {
            $sourceIds[(string)$l['source_link_id']] = true;
        }
    }
    $sourceTitles = [];
    if ($sourceIds) {
        $ids = implode(',', array_map('rawurlencode', array_keys($sourceIds)));
        foreach (supabase_get("link_items?select=id,title&id=in.($ids)") as $src) {
            $sourceTitles[$src['id']] = $src['title'] ?? null;
        }
    }

    $items = [];
    foreach ($rows as $l) {
        $overrides = $l['custom_overrides'] ?? null;
        $srcId = $l['source_link_id'] ?? null;
        if (is_array($overrides) && array_key_exists('title', $overrides)) {
            $title = (string)($overrides['title'] ?? '');
        } elseif (!empty($l['use_library_defaults']) && $srcId && isset($sourceTitles[$srcId])) {
            $title = (string)$sourceTitles[$srcId];
        } else {
            $title = (string)($l['title'] ?? '');
        }
        $items[] = ['title' => $title !== '' ? $title : 'Untitled', 'url' => (string)($l['url'] ?? '')];
    }
    return $items;
}

// Detect user agent type
$ua = $_SERVER['HTTP_USER_AGENT'] ?? '';

$socialCrawlers = ['facebookexternalhit', 'Twitterbot', 'LinkedInBot', 'Slackbot', 'Discordbot', 'WhatsApp', 'TelegramBot'];
$searchEngineBots = ['Googlebot', 'bingbot', 'DuckDuckBot', 'YandexBot', 'Baiduspider'];

$isSocialCrawler = false;
foreach ($socialCrawlers as $bot) {
    if (stripos($ua, $bot) !== false) {
        $isSocialCrawler = true;
        break;
    }
}

$isSearchEngine = false;
foreach ($searchEngineBots as $bot) {
    if (stripos($ua, $bot) !== false) {
        $isSearchEngine = true;
        break;
    }
}

$isCrawler = $isSocialCrawler || $isSearchEngine;

// If not a crawler, redirect to the SPA
if (!$isCrawler) {
    $path = $_SERVER['REQUEST_URI'];
    header("Location: /public.html" . (strpos($path, '?') !== false ? '?' . parse_url($path, PHP_URL_QUERY) : ''));
    exit;
}

// Parse URL: /u/username/slug or ?user=...&collection=...
$collectionId = null;
$username = null;
$slug = null;
$path = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);

if (preg_match('#^/u/([^/]+)/([^/]+)/?$#', $path, $matches)) {
    $username = rawurldecode($matches[1]);
    $slug = rawurldecode($matches[2]);

    // Look up user by username
    $profiles = supabase_get('profiles?username=eq.' . rawurlencode($username) . '&select=id');

    if ($profiles && count($profiles) > 0) {
        $ownerId = $profiles[0]['id'];
        // Look up collection by slug + owner
        $colls = supabase_get('link_lists?owner_id=eq.' . rawurlencode($ownerId) . '&slug=eq.' . rawurlencode($slug) . '&select=id');
        if ($colls && count($colls) > 0) {
            $collectionId = $colls[0]['id'];
        } else {
            // Renamed collection: old slugs live in presentation_data.previous_slugs.
            // Send crawlers to the current address with a permanent redirect.
            $renamed = supabase_get('link_lists?owner_id=eq.' . rawurlencode($ownerId)
                . '&presentation_data->previous_slugs=cs.' . rawurlencode(json_encode([$slug], JSON_UNESCAPED_UNICODE))
                . '&select=slug&order=created_at.asc&limit=1');
            if ($renamed && !empty($renamed[0]['slug'])) {
                header('Location: /u/' . rawurlencode($username) . '/' . rawurlencode($renamed[0]['slug']), true, 301);
                exit;
            }
        }
    }
} else {
    $collectionId = $_GET['collection'] ?? null;
}

// Collection IDs are UUIDs; ignore anything else (it would otherwise be
// spliced into the Supabase query string).
if (!is_string($collectionId) || !preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i', $collectionId)) {
    $collectionId = null;
}

// Default OG values
$ogTitle = 'AcademiQR Collection';
$ogDescription = 'Academic link collection powered by AcademiQR';
$ogImage = 'https://natzpfyxpuycsuuzbqrd.supabase.co/storage/v1/object/public/assets/AcademiQR_logo_blue.png';
$ownerName = '';
$conference = '';
$eventDate = '';
$linkItems = [];
$found = false;      // unknown URLs get a real 404 + noindex (they used to be indexed as 200s)
$protected = false;  // private / passkey collections: no links listed, not indexed

if ($collectionId) {
    // Fetch collection
    $collections = supabase_get('link_lists?id=eq.' . rawurlencode($collectionId) . '&select=presentation_data,owner_id,visibility,passkey_hash');

    if ($collections && count($collections) > 0) {
        $found = true;
        $coll = $collections[0];
        $protected = ($coll['visibility'] ?? 'public') !== 'public' || !empty($coll['passkey_hash']);
        $pd = $coll['presentation_data'] ?? [];
        $ogTitle = $pd['title'] ?? 'AcademiQR Collection';
        $conference = $pd['conference'] ?? '';
        $eventDate = $pd['date'] ?? $pd['event_date'] ?? ''; // the app stores presentation_data.date
        if ($eventDate !== '' && preg_match('/^\d{4}-\d{2}-\d{2}$/', $eventDate)) {
            $ts = strtotime($eventDate);
            if ($ts !== false) $eventDate = date('F j, Y', $ts);
        }

        $parts = [];

        // Fetch profile for display name + photo
        $ownerId = $coll['owner_id'];
        $profs = supabase_get('profiles?id=eq.' . rawurlencode($ownerId) . '&select=display_name,profile_photo');

        if ($profs && count($profs) > 0) {
            if (!empty($profs[0]['display_name'])) {
                $ownerName = $profs[0]['display_name'];
                $parts[] = $ownerName;
            }
            if (!empty($profs[0]['profile_photo']) && !str_starts_with($profs[0]['profile_photo'], 'data:')) {
                $ogImage = $profs[0]['profile_photo'];
            }
        }

        if (!empty($conference)) $parts[] = $conference;
        $ogDescription = count($parts) > 0 ? $ogTitle . ' — ' . implode(' • ', $parts) : $ogTitle;

        // Fetch link items for search engine rendering (never for protected collections)
        if ($isSearchEngine && !$protected) {
            $linkItems = load_link_items($collectionId);
        }
    }
}

$ogTitle = htmlspecialchars($ogTitle, ENT_QUOTES, 'UTF-8');
$ogDescription = htmlspecialchars($ogDescription, ENT_QUOTES, 'UTF-8');
$ogImage = htmlspecialchars($ogImage, ENT_QUOTES, 'UTF-8');
$ogUrl = htmlspecialchars('https://academiqr.com' . $_SERVER['REQUEST_URI'], ENT_QUOTES, 'UTF-8');
// Short URLs: canonical without any query string (tracking params etc.); legacy
// public.html?collection= URLs need their query.
$canonicalUrl = $username !== null
    ? htmlspecialchars('https://academiqr.com' . $path, ENT_QUOTES, 'UTF-8')
    : $ogUrl;
$noindex = !$found || $protected;
if (!$found && $supabaseFailed) {
    // Couldn't look it up right now: tell crawlers to come back, don't call it missing
    http_response_code(503);
    header('Retry-After: 300');
    $noindex = false;
} elseif (!$found) {
    http_response_code(404);
    $ogTitle = 'Collection not found';
}

// --- Search Engine Bot: Full SSR HTML ---
if ($isSearchEngine) {
    $ownerNameSafe = htmlspecialchars($ownerName, ENT_QUOTES, 'UTF-8');
    $conferenceSafe = htmlspecialchars($conference, ENT_QUOTES, 'UTF-8');
    $eventDateSafe = htmlspecialchars($eventDate, ENT_QUOTES, 'UTF-8');

    // Build JSON-LD structured data
    $jsonLd = [
        '@context' => 'https://schema.org',
        '@type' => 'CollectionPage',
        'name' => html_entity_decode($ogTitle, ENT_QUOTES, 'UTF-8'),
        'description' => html_entity_decode($ogDescription, ENT_QUOTES, 'UTF-8'),
        'url' => html_entity_decode($canonicalUrl, ENT_QUOTES, 'UTF-8'),
    ];
    if (!empty($ownerName)) {
        $jsonLd['author'] = [
            '@type' => 'Person',
            'name' => $ownerName,
        ];
    }
    if (!empty($conference)) {
        $jsonLd['about'] = [
            '@type' => 'Event',
            'name' => $conference,
        ];
    }
    if (count($linkItems) > 0) {
        $jsonLd['hasPart'] = [];
        foreach ($linkItems as $item) {
            $jsonLd['hasPart'][] = [
                '@type' => 'WebPage',
                'name' => $item['title'] ?? '',
                'url' => $item['url'] ?? '',
            ];
        }
    }
    $jsonLdJson = json_encode($jsonLd, JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT | JSON_HEX_TAG | JSON_HEX_AMP);
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title><?= $ogTitle ?> | AcademiQR</title>
  <meta name="description" content="<?= $ogDescription ?>">
  <link rel="canonical" href="<?= $canonicalUrl ?>">
<?php if ($noindex): ?>
  <meta name="robots" content="noindex">
<?php endif; ?>

  <!-- Open Graph -->
  <meta property="og:title" content="<?= $ogTitle ?>">
  <meta property="og:description" content="<?= $ogDescription ?>">
  <meta property="og:image" content="<?= $ogImage ?>">
  <meta property="og:url" content="<?= $ogUrl ?>">
  <meta property="og:type" content="website">

  <!-- Twitter Card -->
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="<?= $ogTitle ?>">
  <meta name="twitter:description" content="<?= $ogDescription ?>">
  <meta name="twitter:image" content="<?= $ogImage ?>">

  <!-- JSON-LD Structured Data -->
  <script type="application/ld+json"><?= $jsonLdJson ?></script>

  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 720px; margin: 0 auto; padding: 2rem 1rem; color: #1a1a2e; line-height: 1.6; }
    h1 { font-size: 1.75rem; margin-bottom: 0.5rem; color: #16213e; }
    .meta { color: #555; margin-bottom: 1.5rem; }
    .meta p { margin: 0.25rem 0; }
    ul { list-style: none; padding: 0; }
    ul li { padding: 0.75rem 0; border-bottom: 1px solid #eee; }
    ul li a { color: #0f3460; text-decoration: none; font-weight: 500; }
    ul li a:hover { text-decoration: underline; }
    footer { margin-top: 2rem; padding-top: 1rem; border-top: 1px solid #ddd; font-size: 0.875rem; color: #777; }
    footer a { color: #0f3460; }
  </style>
</head>
<body>
  <h1><?= $ogTitle ?></h1>

  <div class="meta">
<?php if (!empty($conferenceSafe)): ?>
    <p>Conference / Event: <?= $conferenceSafe ?></p>
<?php endif; ?>
<?php if (!empty($eventDateSafe)): ?>
    <p>Date: <?= $eventDateSafe ?></p>
<?php endif; ?>
<?php if (!empty($ownerNameSafe)): ?>
    <p>By <?= $ownerNameSafe ?></p>
<?php endif; ?>
  </div>

<?php if (count($linkItems) > 0): ?>
  <ul>
<?php foreach ($linkItems as $item):
    $linkTitle = htmlspecialchars($item['title'] ?? 'Untitled', ENT_QUOTES, 'UTF-8');
    $rawUrl = (string)($item['url'] ?? '');
    $linkUrl = preg_match('#^https?://#i', $rawUrl) ? htmlspecialchars($rawUrl, ENT_QUOTES, 'UTF-8') : '#';
?>
    <li><a href="<?= $linkUrl ?>"><?= $linkTitle ?></a></li>
<?php endforeach; ?>
  </ul>
<?php endif; ?>

  <footer>
    Powered by <a href="https://academiqr.com">AcademiQR</a> — Academic link collections made simple.
  </footer>
</body>
</html>
<?php
    exit;
}

// --- Social Media Crawler: Minimal OG HTML ---
?>
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title><?= $ogTitle ?> | AcademiQR</title>
  <meta name="description" content="<?= $ogDescription ?>">
  <meta property="og:title" content="<?= $ogTitle ?>">
  <meta property="og:description" content="<?= $ogDescription ?>">
  <meta property="og:image" content="<?= $ogImage ?>">
  <meta property="og:url" content="<?= $ogUrl ?>">
  <meta property="og:type" content="website">
  <meta name="twitter:card" content="summary">
  <meta name="twitter:title" content="<?= $ogTitle ?>">
  <meta name="twitter:description" content="<?= $ogDescription ?>">
  <meta name="twitter:image" content="<?= $ogImage ?>">
</head>
<body>
  <p>Redirecting...</p>
  <script>window.location.href = <?= json_encode(html_entity_decode($ogUrl, ENT_QUOTES, 'UTF-8'), JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP | JSON_HEX_APOS | JSON_HEX_QUOT) ?>;</script>
</body>
</html>
