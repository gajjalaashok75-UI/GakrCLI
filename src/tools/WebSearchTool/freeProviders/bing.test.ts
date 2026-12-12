import { describe, expect, test } from 'bun:test'
import {
  parseBingImageResults,
  parseBingVideoResults,
  parseBingWebResults,
} from './bing.js'

const WEB_HTML = `
<ol id="b_results">
  <li class="b_algo">
    <h2><a href="https://example.org/first">First Result</a></h2>
    <div class="b_caption"><p class="b_lineclamp2">First snippet.<a class="b_algoReadMore" href="#">Read more</a></p></div>
  </li>
  <li class="b_algo">
    <h2><a href="https://example.net/second">Second Result</a></h2>
    <div class="b_caption"><p class="b_lineclamp2">Second snippet.</p></div>
  </li>
</ol>`

const IMAGE_HTML = `
<a class="iusc" m="{&quot;murl&quot;:&quot;https://img.example/one.jpg&quot;,&quot;turl&quot;:&quot;https://thumb.example/one.jpg&quot;,&quot;purl&quot;:&quot;https://page.example/one&quot;,&quot;t&quot;:&quot;Image One&quot;,&quot;desc&quot;:&quot;A red panda&quot;}"></a>
<a class="iusc" m="{&quot;murl&quot;:&quot;https://img.example/two.jpg&quot;,&quot;purl&quot;:&quot;https://page.example/two&quot;,&quot;t&quot;:&quot;Image Two&quot;}"></a>
<a class="iusc" m="not-json"></a>`

const VIDEO_HTML = `
<div class="mc_vtvc_meta_row"><span class="mc_vtvc_meta_row_channel">Nature Channel</span></div>
<div class="vrhdata" vrhm="{&quot;murl&quot;:&quot;https://vimeo.com/12345&quot;,&quot;vt&quot;:&quot;A Video&quot;,&quot;du&quot;:&quot;01:02:03&quot;,&quot;thid&quot;:&quot;THUMB&quot;}"></div>`

describe('parseBingWebResults', () => {
  test('extracts titles, urls and snippets', () => {
    const hits = parseBingWebResults(WEB_HTML, 10)
    expect(hits).toHaveLength(2)
    expect(hits[0]).toMatchObject({
      title: 'First Result',
      url: 'https://example.org/first',
      snippet: 'First snippet.',
      source: 'example.org',
      provider: 'bing-html',
    })
  })

  test('honours the limit', () => {
    expect(parseBingWebResults(WEB_HTML, 1)).toHaveLength(1)
  })

  test('returns nothing for a page without organic results', () => {
    expect(parseBingWebResults('<ol id="b_results"></ol>', 5)).toEqual([])
  })
})

describe('parseBingImageResults', () => {
  test('carries the image, thumbnail, page and size metadata', () => {
    const hits = parseBingImageResults(IMAGE_HTML, 10)
    expect(hits).toHaveLength(2)
    expect(hits[0]).toMatchObject({
      title: 'Image One',
      url: 'https://page.example/one',
      image_url: 'https://img.example/one.jpg',
      thumbnail_url: 'https://thumb.example/one.jpg',
      snippet: 'A red panda',
      provider: 'bing-html',
    })
  })

  test('falls back to the image URL when no thumbnail is present', () => {
    const hits = parseBingImageResults(IMAGE_HTML, 10)
    expect(hits[1]?.thumbnail_url).toBe('https://img.example/two.jpg')
  })

  test('skips malformed metadata attributes', () => {
    expect(parseBingImageResults(IMAGE_HTML, 10)).toHaveLength(2)
  })
})

describe('parseBingVideoResults', () => {
  test('carries duration, thumbnail, channel and platform', () => {
    const hits = parseBingVideoResults(VIDEO_HTML, 10)
    expect(hits).toHaveLength(1)
    expect(hits[0]).toMatchObject({
      title: 'A Video',
      url: 'https://vimeo.com/12345',
      duration: '1:02:03',
      publisher: 'Nature Channel',
      published_on: 'Vimeo',
      thumbnail_url: 'https://tse1.mm.bing.net/th?id=THUMB&pid=Api',
      provider: 'bing-html',
    })
  })
})
