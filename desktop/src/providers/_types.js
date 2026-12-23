/**
 * @typedef {{name: string, careers_url: string, api?:string}} PortalEntry
 * @typedef {{title:string, url:string, location:string, company:string, postingId?:string|number, requisitionId?:string|number, description?:string}} Job
 * @typedef {{fetchJson:(url:string,opts?:{timeoutMs?:number,redirect?:string})=>Promise<any>}} Context
 * @typedef {{id:string,detect:(entry:PortalEntry)=>{url:string}|null,fetch:(entry:PortalEntry,ctx:Context)=>Promise<Job[]>}} Provider
 */
export {}
