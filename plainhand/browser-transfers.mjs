import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const HANDLE = 'https://api.ashbyhq.com/file.createFileUploadHandle';
const GRAPHQL_HANDLE_OP = 'ApiCreateFileUploadHandle';
// Exact public mutation document observed on jobs.ashbyhq.com, 2026-11-24.
const GRAPHQL_HANDLE_HASH = '512339bdc70b71ab15852e143749296bc8fcb4e36d425f1237dd1554468b7022';
// After the S3 transfer, Ashby binds the uploaded file to the form field with
// ApiSetFormValueToFile; without it the page shows "There was a problem with the
// network connection" and the field stays empty. Exact document observed on
// jobs.ashbyhq.com (Harvey), 2026-12-05.
const GRAPHQL_BIND_OP = 'ApiSetFormValueToFile';
const GRAPHQL_BIND_HASH = 'a6798f9c5e490dcde33477f1f5c25a95672376d6959178224dedbc543df21dc2';
// How long to wait for Ashby's bind once the transfer is accepted.
const BIND_GRACE_MS = 2000;
const ASHBY_GRAPHQL = url => url.origin === 'https://jobs.ashbyhq.com' && url.pathname === '/api/non-user-graphql' && !url.username && !url.password && !url.hash;
function handleBody(request, file) {
  try {
    const body = request.postDataJSON();
    return request.method() === 'POST' && Object.keys(body).sort().join(',') === 'contentLength,contentType,fileUploadContext,filename' &&
      body.fileUploadContext === 'ApplicationForm' && body.filename === file.name && body.contentType === 'application/pdf' && body.contentLength === file.bytes.length;
  } catch { return false; }
}
function graphqlHandleRequest(request, file, frameUrl) {
  try {
    if (request.method() !== 'POST') return false;
    const url = new URL(request.url());
    if (!ASHBY_GRAPHQL(url)) return false;
    const keys = [...url.searchParams.keys()];
    if (keys.length && (keys.length !== 1 || keys[0] !== 'op' || url.searchParams.get('op') !== GRAPHQL_HANDLE_OP)) return false;
    const body = request.postDataJSON();
    if (!body || typeof body !== 'object' || Object.keys(body).sort().join(',') !== 'operationName,query,variables') return false;
    if (body.operationName !== GRAPHQL_HANDLE_OP || typeof body.query !== 'string' || body.query.length > 10000) return false;
    if (createHash('sha256').update(body.query).digest('hex') !== GRAPHQL_HANDLE_HASH) return false;
    const vars = body.variables;
    const frameParts = new URL(frameUrl).pathname.split('/').filter(Boolean);
    if (!frameParts.length || !vars || typeof vars !== 'object' || Array.isArray(vars)) return false;
    return Object.keys(vars).sort().join(',') === 'contentLength,contentType,fileUploadContext,filename,organizationHostedJobsPageName' &&
      ['ApplicationForm', 'NonUserFormEngine'].includes(vars.fileUploadContext) &&
      vars.organizationHostedJobsPageName === decodeURIComponent(frameParts[0]) &&
      vars.filename === file.name &&
      vars.contentType === 'application/pdf' &&
      vars.contentLength === file.bytes.length;
  } catch { return false; }
}
// The one form write Plainhand permits: binding the handle it just transferred, for
// the approved PDF, to the field it is filling, on this posting's own form. One per
// transfer; any other path, handle, organization, document or extra variable is refused.
function graphqlBindRequest(request, active) {
  try {
    if (request.method() !== 'POST' || !active.grant?.handle || !active.fieldPath) return false;
    const url = new URL(request.url());
    if (!ASHBY_GRAPHQL(url)) return false;
    const keys = [...url.searchParams.keys()];
    if (keys.length && (keys.length !== 1 || keys[0] !== 'op' || url.searchParams.get('op') !== GRAPHQL_BIND_OP)) return false;
    const body = request.postDataJSON();
    if (!body || typeof body !== 'object' || Object.keys(body).sort().join(',') !== 'operationName,query,variables') return false;
    if (body.operationName !== GRAPHQL_BIND_OP || typeof body.query !== 'string' || body.query.length > 10000) return false;
    if (createHash('sha256').update(body.query).digest('hex') !== GRAPHQL_BIND_HASH) return false;
    const vars = body.variables;
    const frameParts = new URL(active.frame.url()).pathname.split('/').filter(Boolean);
    if (!frameParts.length || !vars || typeof vars !== 'object' || Array.isArray(vars)) return false;
    const names = Object.keys(vars).sort().join(',');
    if (names !== 'fileHandle,formDefinitionIdentifier,formRenderIdentifier,organizationHostedJobsPageName,path' && names !== 'fileHandle,formRenderIdentifier,organizationHostedJobsPageName,path') return false;
    return vars.organizationHostedJobsPageName === decodeURIComponent(frameParts[0]) &&
      vars.fileHandle === active.grant.handle &&
      vars.path === active.fieldPath &&
      typeof vars.formRenderIdentifier === 'string' && vars.formRenderIdentifier.length > 0 && vars.formRenderIdentifier.length <= 200 &&
      (vars.formDefinitionIdentifier === undefined || vars.formDefinitionIdentifier === null || (typeof vars.formDefinitionIdentifier === 'string' && vars.formDefinitionIdentifier.length <= 1000));
  } catch { return false; }
}
function uploadDestination(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port &&
      /(?:^|\.)s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/.test(url.hostname);
  } catch { return false; }
}
const GREENHOUSE_ORIGINS = new Set(['https://boards.greenhouse.io', 'https://job-boards.greenhouse.io', 'https://job-boards.eu.greenhouse.io']);
function greenhousePresignedUrl(value) {
  try {
    const url = new URL(value);
    return GREENHOUSE_ORIGINS.has(url.origin) && url.pathname === '/uncacheable_attributes/presigned_fields';
  } catch { return false; }
}
// Parse only this narrow presigned multipart format; never log bodies or tokens.
function signedMultipart(request, grant, file) {
  const type = request.headers()['content-type'] || '';
  const boundary = type.match(/^multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^;\s]+))$/i);
  if (!boundary) return false;
  const marker = Buffer.from('--' + (boundary[1] || boundary[2]));
  const body = request.postDataBuffer();
  if (!body || body.length > file.bytes.length + 100000) return false;
  const optional = grant.optional || {};
  const values = new Map(); let offset = 0, foundFile = false, outbound = body;
  while (offset < body.length) {
    if (!body.subarray(offset, offset + marker.length).equals(marker)) return false;
    offset += marker.length;
    if (body.subarray(offset, offset + 2).toString() === '--') return foundFile && Object.keys(grant.fields).every(k => values.has(k)) ? outbound : false;
    if (body.subarray(offset, offset + 2).toString() !== '\r\n') return false;
    offset += 2;
    const endHeader = body.indexOf('\r\n\r\n', offset);
    if (endHeader < 0 || endHeader - offset > 10000) return false;
    const header = body.subarray(offset, endHeader).toString();
    const disposition = header.match(/^content-disposition: form-data; name="([^"]+)"(?:; filename="([^"]+)")?\r?$/im);
    if (!disposition) return false;
    const next = body.indexOf(Buffer.concat([Buffer.from('\r\n'), marker]), endHeader + 4);
    if (next < 0) return false;
    const content = body.subarray(endHeader + 4, next), name = disposition[1];
    if (name === 'file') {
      if (foundFile || !Object.keys(grant.fields).every(k => values.has(k)) || disposition[2] !== file.name || !/^content-type: application\/pdf\r?$/im.test(header) || content.length && !content.equals(file.bytes)) return false;
      // Chromium's protocol omits disk-file bytes in intercepted multipart data.
      // Rebuild that part from our already approved bytes before it leaves.
      if (!content.length) outbound = Buffer.concat([body.subarray(0, endHeader + 4), file.bytes, body.subarray(next)]);
      foundFile = true;
    } else {
      if (foundFile || disposition[2] || values.has(name)) return false;
      if (Object.hasOwn(grant.fields, name)) {
        if (content.toString() !== grant.fields[name]) return false;
      } else if (Object.hasOwn(optional, name)) {
        if (!optional[name](content.toString())) return false;
      } else return false;
      values.set(name, true);
    }
    offset = next + 2;
  }
  return false;
}

// Each grant exists only during one explicitly requested approved-resume fill.
// A signed URL is never a general host allowlist and never enters model context.
export class ResumeTransfers {
  constructor(context) {
    this.active = null;
    this.pending = Promise.resolve();
    this.greenhouseGrants = new WeakMap();
    context.on('response', response => {
      if (response.request().method() === 'GET' && greenhousePresignedUrl(response.url()) && response.ok()) {
        const frame = response.frame();
        response.json().then(json => {
          const resume = json?.resume;
          if (!uploadDestination(json?.url) || !resume?.fields || typeof resume.fields !== 'object' || Array.isArray(resume.fields) || !Object.values(resume.fields).every(v => typeof v === 'string') || typeof resume.key !== 'string') return;
          const keyPrefix = resume.key.split('{')[0];
          if (!keyPrefix) return;
          this.greenhouseGrants.set(frame, {
            url: new URL(json.url).href,
            fields: { ...resume.fields },
            optional: {
              'Content-Type': v => v === 'application/pdf' || v === 'application/octet-stream',
              utf8: v => v.length <= 8,
              authenticity_token: v => v.length > 0 && v.length <= 256,
              key: v => v.startsWith(keyPrefix) && v.length <= 512,
            },
          });
        }).catch(() => {});
      }
      const active = this.active;
      if (!active || response.request() !== active.handleRequest) return;
      this.pending = (async () => {
        try {
          const json = await response.json();
          const result = json.success === true ? json.results : (!json.errors?.length ? json.data?.fileUploadHandle : null);
          if (typeof result?.url === 'string') active.offered = result.url;
          if (!response.ok() || !result || !uploadDestination(result.url) || !result.fields || typeof result.fields !== 'object' || Array.isArray(result.fields) || !Object.values(result.fields).every(v => typeof v === 'string')) return;
          if (result.fields['Content-Type'] && result.fields['Content-Type'] !== 'application/pdf') return;
          if (this.active === active) active.grant = { url: result.url, fields: { 'Content-Type': 'application/pdf', ...result.fields }, handle: active.graphql && typeof result.handle === 'string' && result.handle.length <= 500 ? result.handle : null };
        } catch {}
      })();
    });
  }
  // fieldPath: the form's own identifier for the field being filled (Ashby's
  // data-field-path), so a bind can only attach the file to that field.
  async begin(filePath, frame, { fieldPath = '' } = {}) {
    if (this.active) throw new Error('An attachment transfer is already active.');
    const bytes = await readFile(filePath);
    if (!bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) || bytes.length > 20 * 1024 * 1024) throw new Error('The approved attachment must be a PDF under 20 MB.');
    const active = { frame, fieldPath: typeof fieldPath === 'string' ? fieldPath : '', file: { name: path.basename(filePath), bytes }, expires: Date.now() + 15000, events: [], inflight: new Set(), handleRequest: null, grant: null };
    this.active = active;
    return active;
  }
  async allow(request) {
    const active = this.active;
    if (!active || Date.now() > active.expires || !['xhr', 'fetch'].includes(request.resourceType())) return false;
    // Do not permit a request from an unrelated frame/tab to consume this grant.
    let origin;
    try { if (request.frame() !== active.frame) return false; origin = new URL(request.frame().url()).origin; } catch { return false; }
    if (GREENHOUSE_ORIGINS.has(origin)) {
      const grant = this.greenhouseGrants.get(active.frame);
      if (!grant || active.consumed || request.url() !== grant.url || request.method() !== 'POST') return false;
      const postData = signedMultipart(request, grant, active.file);
      if (!postData) return false;
      active.consumed = true;
      this.observe(request, active, 'transfer');
      return { postData };
    }
    if (origin !== 'https://jobs.ashbyhq.com') return false;
    const graphql = graphqlHandleRequest(request, active.file, active.frame.url());
    const isHandle = (request.url() === HANDLE && handleBody(request, active.file)) || graphql;
    if (isHandle && !active.handleRequest) {
      active.handleRequest = request;
      active.graphql = graphql;
      this.observe(request, active, 'handle');
      return {};
    }
    await this.pending;
    if (this.active === active && active.consumed && !active.bound && graphqlBindRequest(request, active)) {
      active.bound = true;
      this.observe(request, active, 'bind', async response => { try { const json = await response.json(); return !json.errors?.length && Boolean(json.data?.setFormValueToFile); } catch { return false; } });
      return {};
    }
    if (this.active !== active || !active.grant || active.consumed || request.url() !== active.grant.url || request.method() !== 'POST') return false;
    const postData = signedMultipart(request, active.grant, active.file);
    if (!postData) return false;
    active.consumed = true;
    this.observe(request, active, 'transfer');
    return { postData };
  }
  // A write Plainhand refused while a transfer is active fails that transfer only
  // when it could be part of it: from the same frame, to the portal's own site, an
  // upload destination, or the URL the handle offered. Another frame's or a third
  // party's analytics beacon is not the attachment.
  refused(request) {
    const active = this.active;
    if (!active) return;
    try {
      if (request.frame() !== active.frame) return;
      const url = new URL(request.url()), site = host => host.split('.').slice(-2).join('.');
      if (site(url.hostname) !== site(new URL(active.frame.url()).hostname) && !uploadDestination(url.href) && url.href !== active.offered) return;
      // Ashby's per-keystroke form autosave is not part of an attachment.
      if (ASHBY_GRAPHQL(url) && url.searchParams.get('op') === 'ApiSetFormValue') return;
      // Lever reads a chosen resume with POST /parseResume only to prefill the form; the
      // file stays in the input and goes with the candidate's own submit.
      if (['jobs.lever.co', 'jobs.eu.lever.co'].includes(url.hostname) && url.pathname === '/parseResume') return;
    } catch { return; }
    active.events.push({ kind: 'blocked', state: 'failed' });
  }
  observe(request, active, kind, verify = null) {
    const event = { kind, state: 'pending' };
    active.events.push(event);
    const settled = new Promise(resolve => {
      const page = request.frame().page();
      let verifying = false;
      const finish = state => { event.state = state; page.off('response', received); page.off('requestfinished', finished); page.off('requestfailed', failed); resolve(); };
      // A 204 acknowledgement may be followed by Chromium ERR_ABORTED even
      // though fetch received the successful response. Observe HTTP status.
      // With `verify`, the response body decides (a GraphQL error is a 200).
      const received = async response => {
        if (response.request() !== request) return;
        if (!verify) return finish(response.ok() ? 'accepted' : 'failed');
        verifying = true;
        finish(response.ok() && await verify(response) ? 'accepted' : 'failed');
      };
      const finished = async req => { if (req === request && !verify) { const response = await req.response().catch(() => null); finish(response?.ok() ? 'accepted' : 'failed'); } };
      const failed = req => { if (req === request && !verifying) finish('failed'); };
      page.on('response', received); page.on('requestfinished', finished); page.on('requestfailed', failed);
      active.cleanup ||= []; active.cleanup.push(() => finish(event.state));
    });
    active.inflight.add(settled);
    settled.finally(() => active.inflight.delete(settled));
  }
  async finish(active) {
    // Give change handlers time to start their transfer; then await bounded work.
    await new Promise(resolve => setTimeout(resolve, 150));
    while (Date.now() < active.expires) {
      if (active.events.some(e => e.state === 'failed')) break;
      const transferred = active.events.find(e => e.kind === 'transfer' && e.state === 'accepted');
      if (transferred && !active.graphql) break;
      // Ashby GraphQL: the file counts once the form has bound it, or when no bind
      // follows within a short grace (older forms did not bind).
      if (transferred) {
        transferred.at ??= Date.now();
        const bind = active.events.find(e => e.kind === 'bind');
        if (bind ? bind.state !== 'pending' : Date.now() - transferred.at > BIND_GRACE_MS) break;
      }
      if (!active.events.length) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const events = active.events.map(({ kind, state }) => ({ kind, state }));
    for (const cleanup of active.cleanup || []) cleanup();
    if (this.active === active) this.active = null;
    if (events.some(e => e.state === 'failed')) return { state: 'failed' };
    if (events.some(e => e.state === 'pending')) return { state: 'pending' };
    if (events.some(e => e.kind === 'transfer' && e.state === 'accepted')) return { state: 'server-accepted' };
    if (events.length) return { state: 'unconfirmed' };
    return { state: 'selected' };
  }
}
