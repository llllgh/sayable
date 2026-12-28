// @vitest-environment happy-dom
import {afterEach,describe,it,expect,vi} from 'vitest';
import {fetchSource,sourceURL} from '../js/reading-source.js';

const url='https://example.com/blog/post/';
const shell='<title>Loading</title><main id="app">Loading…</main><script type="module"></script>';
const paragraph='A reader should be able to find the original text and see exactly which chapter they have opened.';
const page={url,html:`<title>Field notes</title><h1>Field notes</h1><article>${Array.from({length:9},(_,i)=>`<p>Note ${i+1}. ${paragraph}</p>`).join('')}</article>`};
describe('article preview on Android',()=>{
  it('does not start a WebView when direct content is readable',async()=>{
    const client={fetch:vi.fn().mockResolvedValue(page),render:vi.fn()};
    expect((await fetchSource(url,{client})).raw).toContain('Note 9.');
    expect(client.render).not.toHaveBeenCalled();
  });
  it('falls back once on an HTML shell and validates the rendered article',async()=>{
    const client={fetch:vi.fn().mockResolvedValue({url,html:shell}),render:vi.fn().mockResolvedValue(page)};
    expect((await fetchSource(url,{client})).title).toBe('Field notes');
    expect(client.render.mock.calls[0][0]).toMatchObject({url,manual:false});
    client.render.mockResolvedValue({url,html:shell});
    await expect(fetchSource(url,{client})).rejects.toMatchObject({code:'OPEN_ORIGINAL'});
  });
  it('preserves separate hash chapters and does not read the unrelated static home page',async()=>{
    const route='https://example.com/#/chapter/one';
    const client={fetch:vi.fn(),render:vi.fn().mockResolvedValue({...page,url:route})};
    expect((await fetchSource(route,{client})).source.url).toBe(route);
    expect(client.fetch).not.toHaveBeenCalled();
    expect(sourceURL('https://example.com/post#footnote')).toBe('https://example.com/post');
  });
  it('offers manual preview of a short static note without waiting for scripts',async()=>{
    const short={url,html:`<title>Brief note</title><article><h1>Brief note</h1><p>${paragraph} ${paragraph}</p></article>`};
    const client={fetch:vi.fn().mockResolvedValue(short),render:vi.fn().mockResolvedValue(short)};
    await expect(fetchSource(url,{client})).rejects.toMatchObject({code:'OPEN_ORIGINAL'});
    expect(client.render).not.toHaveBeenCalled();
    expect((await fetchSource(url,{client,manual:true})).raw).toContain(paragraph);
  });
  it('does not render on a server refusal or if the reader left during direct fetch',async()=>{
    const controller=new AbortController();
    const client={fetch:vi.fn().mockRejectedValue(Error('HTTP 403')),render:vi.fn()};
    await expect(fetchSource(url,{client})).rejects.toThrow('HTTP 403');
    client.fetch.mockImplementation(()=>{controller.abort();return {url,html:shell};});
    await expect(fetchSource(url,{client,signal:controller.signal})).rejects.toMatchObject({name:'AbortError'});
    expect(client.render).not.toHaveBeenCalled();
  });
  it('saves the address the reader actually selected and propagates cancellation',async()=>{
    const final='https://example.com/other';
    const client={fetch:vi.fn(),render:vi.fn().mockResolvedValue({...page,url:final}),cancelRender:vi.fn().mockResolvedValue({})};
    expect((await fetchSource(url,{manual:true,client})).source.url).toBe(final);
    const controller=new AbortController();
    client.render.mockImplementation(()=>{controller.abort();return page;});
    await expect(fetchSource(url,{manual:true,client,signal:controller.signal})).rejects.toMatchObject({name:'AbortError'});
    expect(client.cancelRender).toHaveBeenCalledWith({token:expect.any(String)});
  });
});

describe('local web preview without a Capacitor ReadingSource plugin',()=>{
  afterEach(()=>vi.unstubAllGlobals());
  it('requests HTML from the same-origin development service and parses the final page',async()=>{
    const http=vi.fn().mockResolvedValue(new Response(JSON.stringify(page)));
    vi.stubGlobal('fetch',http);
    const result=await fetchSource(url);
    expect(result.title).toBe('Field notes');
    expect(result.raw).toContain('Note 9.');
    const [[endpoint,options]]=http.mock.calls;
    expect(endpoint).toBe('/__reading-source');
    expect(JSON.parse(options.body)).toEqual({kind:'page',url});
  });
  it('offers the source and paste option for JS routes instead of calling native render',async()=>{
    vi.stubGlobal('fetch',vi.fn());
    await expect(fetchSource('https://example.com/#/section')).rejects.toMatchObject({code:'PASTE_ORIGINAL'});
    expect(fetch).not.toHaveBeenCalled();
  });
});
