// X: the pack's shape and how X's own answers become users and posts (src/native/x/parse.ts). The answer shapes are the
// 2026 ones the VideoMakers crawler read from x.com (user: core, profile_bio, relationship_counts, tweet_counts, avatar).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const P = await import('../.test-build/xparse.js');
const pack = JSON.parse(fs.readFileSync(path.join(here, '../../../packs/x/pack.json'), 'utf8'));
const docs = JSON.parse(fs.readFileSync(path.join(here, '../../../packs/x/docs.json'), 'utf8'));
const native = fs.readFileSync(path.join(here, '../src/native/index.ts'), 'utf8');
const manifest = JSON.parse(fs.readFileSync(path.join(here, '../manifest.json'), 'utf8'));

const WRITES = ['x_like', 'x_follow', 'x_reply', 'x_create_post'];
test('x pack: opt-in, x.com only, native steps that exist, four writes, a docs line per tool', () => {
  assert.equal(pack.optIn, true);
  assert.deepEqual(pack.domains, ['x.com']);
  assert.ok(manifest.host_permissions.includes('https://x.com/*'));
  assert.deepEqual(pack.tools.map((t) => t.id), ['x_status', 'x_search', 'x_profile', 'x_post', 'x_about', 'x_like', 'x_follow', 'x_reply', 'x_create_post']);
  for (const t of pack.tools) {
    assert.equal(t.steps.length, 1); assert.equal(t.steps[0].op, 'native');
    assert.ok(native.includes('"' + t.steps[0].fn + '"'), t.steps[0].fn + ' is not in the extension');
    assert.equal(t.kind, WRITES.includes(t.id) ? 'write' : 'read', t.id);
    assert.ok(!('reason' in t.input.properties), t.id);
    assert.ok(docs.tools[t.id] && docs.tools[t.id].title && docs.tools[t.id].summary && docs.tools[t.id].alt, t.id + ' has no docs.json entry');
  }
  const r = pack.tools.find((t) => t.id === 'x_reply');
  assert.equal(r.input.properties.image['x-duo-fetch'], 'image');
  assert.ok(!r.input.required.includes('send'), 'a reply is a check unless send: true');
});

const user = (h, extra = {}) => ({
  __typename: 'User', rest_id: '1' + h.length, core: { screen_name: h, name: h.toUpperCase(), created_at: 'Mon Jan 02 10:00:00 +0000 2023' },
  profile_bio: { description: 'Films https://t.co/a', entities: { description: { urls: [{ url: 'https://t.co/a', expanded_url: 'https://example.com/films' }] } } },
  relationship_counts: { followers: 1200, following: 30 }, tweet_counts: { tweets: 400, media_tweets: 90 }, avatar: { image_url: 'https://pbs.twimg.com/a.jpg' },
  is_blue_verified: true, location: { location: 'Kyiv' }, relationship_perspectives: { following: false, followed_by: true }, ...extra,
});
const tweet = (id, h, text, extra = {}) => ({
  __typename: 'Tweet', rest_id: id, core: { user_results: { result: user(h) } }, views: { count: '5000' },
  legacy: { full_text: text + ' https://t.co/m', created_at: 'Tue Nov 10 12:00:00 +0000 2026', favorite_count: 50, retweet_count: 4, reply_count: 7, quote_count: 1, bookmark_count: 2, lang: 'en', favorited: false,
    entities: { urls: [] }, extended_entities: { media: [{ type: 'video', media_url_https: 'https://pbs.twimg.com/p.jpg', original_info: { width: 1920, height: 1080 }, video_info: { duration_millis: 30000, variants: [{ content_type: 'video/mp4', bitrate: 800, url: 'https://video.twimg.com/low.mp4' }, { content_type: 'video/mp4', bitrate: 2000, url: 'https://video.twimg.com/hi.mp4' }, { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/x.m3u8' }] } }] }, ...extra },
});
const entry = (id, t) => ({ entryId: id, content: { itemContent: { itemType: 'TimelineTweet', tweet_results: { result: t } } } });
const timeline = (entries) => JSON.stringify({ data: { search_by_raw_query: { search_timeline: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries }] } } } } });

test('collect: posts in order, with media, counts, expanded links, quotes folded in, authors kept', () => {
  const quoted = tweet('900', 'other', 'the original');
  const a = tweet('101', 'maker', 'My AI short film', { quoted: true });
  a.quoted_status_result = { result: quoted };
  const b = { __typename: 'TweetWithVisibilityResults', tweet: tweet('102', 'second', 'Episode 2') };
  const r = P.collect([{ op: 'SearchTimeline', status: 200, body: timeline([entry('tweet-101', a), entry('tweet-102', b), entry('cursor-bottom', {})]) }]);
  assert.deepEqual(r.posts.map((p) => p.id), ['101', '102'], 'the quoted post is not listed on its own');
  const p = r.posts[0];
  assert.equal(p.url, 'https://x.com/maker/status/101');
  assert.equal(p.text, 'My AI short film', 'the media link at the end is dropped');
  assert.equal(p.views, 5000); assert.equal(p.likes, 50); assert.equal(p.replies, 7); assert.equal(p.liked, false);
  assert.equal(p.media[0].video_url, 'https://video.twimg.com/hi.mp4', 'the best mp4');
  assert.equal(p.media[0].duration_ms, 30000);
  assert.deepEqual(p.quoted, { id: '900', handle: 'other', text: 'the original' });
  const u = r.users.maker;
  assert.equal(u.bio, 'Films https://example.com/films');
  assert.equal(u.followers, 1200); assert.equal(u.verified, true); assert.equal(u.follows_you, true); assert.equal(u.you_follow, false);
  assert.ok(r.users.other && r.users.second);
});

test('collect: a repost carries the original; people search gives accounts; X errors are reported', () => {
  const orig = tweet('500', 'author', 'Original');
  const rt = tweet('501', 'reposter', 'RT @author: Original', { retweeted_status_result: { result: orig } });
  const people = { entryId: 'user-1', content: { itemContent: { itemType: 'TimelineUser', user_results: { result: user('creator') } } } };
  const r = P.collect([{ op: 'SearchTimeline', status: 200, body: JSON.stringify({ errors: [{ message: 'Rate limit' }], data: { x: { entries: [entry('t', rt), people] } } }) }]);
  assert.equal(r.posts[0].repost_of.id, '500');
  assert.deepEqual(r.people, ['creator']);
  assert.ok(r.users.author, 'the reposted author is kept');
  assert.deepEqual(r.errors, ['Rate limit']);
  assert.equal(P.rateLimited([{ op: 'UserTweets', status: 429, body: '' }]), true);
});

test('collect: a profile timeline inside its user object (data.user.result.timeline, seen 2026-12-30)', () => {
  const mod = { entryId: 'profile-conversation-1', content: { __typename: 'TimelineTimelineModule', items: [
    { entryId: 'profile-conversation-1-tweet-10', item: { itemContent: { itemType: 'TimelineTweet', tweet_results: { result: tweet('10', 'creator', 'their post') } } } },
    { entryId: 'profile-conversation-1-tweet-11', item: { itemContent: { itemType: 'TimelineTweet', tweet_results: { result: tweet('11', 'VideoMakers_io', 'our reply', { in_reply_to_status_id_str: '10', in_reply_to_screen_name: 'creator' }) } } } },
  ] } };
  const body = JSON.stringify({ data: { user: { result: { ...user('VideoMakers_io'), timeline: { timeline: { instructions: [{ type: 'TimelineAddEntries', entries: [mod] }] } } } } } });
  const r = P.collect([{ op: 'UserRepliesTimeline', status: 200, body }]);
  assert.deepEqual(r.posts.map((p) => p.id), ['10', '11']);
  assert.deepEqual(r.posts[1].reply_to, { id: '10', handle: 'creator' });
  assert.ok(r.users.videomakers_io && r.users.creator);
});

test('about: the "About this account" answer', () => {
  const body = JSON.stringify({ data: { user_result_by_screen_name: { result: { core: { screen_name: 'Maker', created_at: 'Mon Jan 02 10:00:00 +0000 2023' }, is_blue_verified: true,
    about_profile: { account_based_in: 'Ukraine', location_accurate: true, source: 'Web', username_changes: { count: '2', last_changed_at_msec: '1700000000000' } } } } } });
  const a = P.aboutFrom('maker', body);
  assert.equal(a.handle, 'Maker'); assert.equal(a.based_in, 'Ukraine'); assert.equal(a.based_in_accurate, true);
  assert.equal(a.source, 'Web'); assert.equal(a.username_changes, 2); assert.equal(a.verified, true);
  assert.equal(a.last_username_change, new Date(1700000000000).toISOString());
  assert.equal(P.aboutFrom('x', '{"data":{}}'), null);
});

test('post links, ids and handles', () => {
  assert.deepEqual(P.postId('https://x.com/Maker/status/2117315811044184360?s=20'), { id: '2117315811044184360', handle: 'Maker' });
  assert.deepEqual(P.postId('https://twitter.com/i/web/status/2117315811044184360'), { id: '2117315811044184360', handle: null });
  assert.deepEqual(P.postId('2117315811044184360'), { id: '2117315811044184360', handle: null });
  assert.equal(P.postId('https://evil.com/a/status/1234567'), null);
  assert.equal(P.handleOf('@VideoMakers_io'), 'VideoMakers_io');
  assert.equal(P.handleOf('https://x.com/VideoMakers_io/media'), 'VideoMakers_io');
  assert.equal(P.handleOf('home'), null);
  assert.equal(P.handleOf('a name'), null);
  assert.equal(P.handleOf('../settings'), null);
});
