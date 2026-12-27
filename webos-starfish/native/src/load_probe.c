/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Phase 1H: own unmapped surface, explicit region and bounded native clip.
 * No foreign window import, identity override, shell role or privilege changes. */
#define _POSIX_C_SOURCE 200809L
#include "load_probe.h"
#include "container_source.h"
#include <dlfcn.h>
#include <errno.h>
#include <stdint.h>
#include <stdatomic.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/* Stable public libwayland-client ABI; dynamically resolved so the service
 * can report a missing runtime library instead of failing to start. */
int run_feed_source(const char *,char *,size_t,ContainerSource *);
const char *feed_stage(void);
struct wl_proxy;
struct wl_display;
struct wl_interface;
struct wl_message { const char *name, *signature; const struct wl_interface **types; };
struct wl_interface { const char *name; int version, method_count; const struct wl_message *methods; int event_count; const struct wl_message *events; };
struct api {
    struct wl_display *(*connect)(const char *);
    void (*disconnect)(struct wl_display *);
    int (*roundtrip)(struct wl_display *);
    int (*get_error)(struct wl_display *);
    struct wl_proxy *(*construct)(struct wl_proxy *, uint32_t, const struct wl_interface *, uint32_t, ...);
    int (*listen)(struct wl_proxy *, void (**)(void), void *);
    void (*destroy)(struct wl_proxy *);
    void (*marshal)(struct wl_proxy *,uint32_t,...);
    const struct wl_interface *registry, *compositor, *surface, *region;
};
static atomic_int stage;
static const char *stages[]={"not_started","library","connect","registry","own_surface","export","cleanup","done","native_feed"};
const char *probe_stage(void) { int i=atomic_load(&stage); return i==8 ? feed_stage() : stages[i>=0 && i<8 ? i:0]; }
static const char *b(int value){return value?"true":"false";}
struct result { uint32_t compositor_name, foreign_name, foreign_version; int have_compositor, have_foreign, export_event; char id[128]; uint32_t type; };
static void global(void *data, struct wl_proxy *registry, uint32_t name, const char *iface, uint32_t version) {
    (void)registry; struct result *r=data;
    if(!strcmp(iface,"wl_compositor") && version>=1){r->have_compositor=1;r->compositor_name=name;}
    if(!strcmp(iface,"wl_webos_foreign") && version>=1){r->have_foreign=1;r->foreign_name=name;r->foreign_version=version;}
}
static void removed(void *data, struct wl_proxy *registry, uint32_t name) {
    (void)registry; struct result *r=data;
    if(r->have_compositor && name==r->compositor_name)r->have_compositor=0;
    if(r->have_foreign && name==r->foreign_name)r->have_foreign=0;
}
static const struct { void (*global)(void *,struct wl_proxy *,uint32_t,const char *,uint32_t); void (*removed)(void *,struct wl_proxy *,uint32_t); } registry_listener={global,removed};
static void assigned(void *data,struct wl_proxy *exported,const char *id,uint32_t type){
    (void)exported; struct result *r=data; r->export_event=1; r->type=type;
    /* Only display a bounded, JSON-safe identifier. */
    if(id){size_t i=0; for(;id[i] && i<sizeof r->id-1;i++){unsigned char c=(unsigned char)id[i];r->id[i]=((c>='a'&&c<='z')||(c>='A'&&c<='Z')||(c>='0'&&c<='9')||c=='_'||c=='-'||c=='.')?(char)c:'?';}r->id[i]=0;}
}
static const struct { void (*assigned)(void *,struct wl_proxy *,const char *,uint32_t); } export_listener={assigned};
/* Wire declarations for v1 of webos-foreign (LG Electronics, Apache-2.0).
 * Only the export request and assigned event are used. No import, set-window
 * or punch-through request is sent. The own surface is never mapped. */
static const struct wl_interface imported_iface={"wl_webos_imported",1,0,NULL,0,NULL};
static const struct wl_message export_events[]={{"window_id_assigned","su",NULL}};
static const struct wl_interface *region_types[2];
static const struct wl_message export_methods[]={{"destroy","",NULL},{"set_exported_window","oo",region_types}};
static const struct wl_interface exported_iface={"wl_webos_exported",1,2,export_methods,1,export_events};
static const struct wl_interface *export_types[]={&exported_iface,NULL,NULL};
static const struct wl_interface *import_types[]={&imported_iface,NULL,NULL};
static const struct wl_message foreign_methods[]={{"destroy","",NULL},{"export_element","nou",export_types},{"import_element","nsu",import_types}};
static const struct wl_interface foreign_iface={"wl_webos_foreign",1,3,foreign_methods,0,NULL};
#define FN(field, symbol) do { *(void **)(&a.field)=dlsym(lib,symbol); if(!a.field)goto done; }while(0)
void run_load_probe(char *out,size_t size){
    struct api a={0}; struct result r={0}; struct wl_display *d=NULL;
    struct wl_proxy *reg=NULL,*comp=NULL,*foreign=NULL,*surface=NULL,*exported=NULL,*src=NULL,*dst=NULL;
    int library=0,symbols=0,connected=0,registry_ok=0,surface_created=0,export_attempted=0,export_ok=0,connection_error=0,protocol_error=0;
    int region_ok=0,feed_attempted=0,safe_cleanup=1;
    char native[4096]="null";
    ContainerSource *source=container_open();
    if(!source){container_error_json(out,size);return;}
    MediaInfo media=container_info();
    const char *failure="none";
    atomic_store(&stage,1); void *lib=dlopen("libwayland-client.so.0",RTLD_NOW|RTLD_LOCAL);
    if(!lib){failure="library_missing";goto done;} library=1;failure="symbols_missing";
    FN(connect,"wl_display_connect"); FN(disconnect,"wl_display_disconnect"); FN(roundtrip,"wl_display_roundtrip"); FN(get_error,"wl_display_get_error"); FN(construct,"wl_proxy_marshal_constructor_versioned"); FN(listen,"wl_proxy_add_listener"); FN(destroy,"wl_proxy_destroy"); FN(marshal,"wl_proxy_marshal");
    a.registry=dlsym(lib,"wl_registry_interface");a.compositor=dlsym(lib,"wl_compositor_interface");a.surface=dlsym(lib,"wl_surface_interface");
    a.region=dlsym(lib,"wl_region_interface");
    if(!a.registry||!a.compositor||!a.surface||!a.region)goto done;
    region_types[0]=a.region;region_types[1]=a.region;
    symbols=1;export_types[1]=a.surface;
    atomic_store(&stage,2);failure="connect_failed";errno=0;d=a.connect(NULL); if(!d){connection_error=errno;goto done;}connected=1;
    atomic_store(&stage,3);failure="registry_failed";
    reg=a.construct((struct wl_proxy *)d,1,a.registry,1,NULL); if(!reg)goto done;
    if(a.listen(reg,(void (**)(void))&registry_listener,&r)<0||a.roundtrip(d)<0)goto done;
    registry_ok=1;
    failure="globals_missing";if(!r.have_compositor||!r.have_foreign)goto done;
    atomic_store(&stage,4);failure="own_surface_failed";
    comp=a.construct(reg,0,a.compositor,1,r.compositor_name,a.compositor->name,1u,NULL);
    foreign=a.construct(reg,0,&foreign_iface,1,r.foreign_name,foreign_iface.name,1u,NULL);
    if(!comp||!foreign)goto done;
    surface=a.construct(comp,0,a.surface,1,NULL);if(!surface)goto done;surface_created=1;
    atomic_store(&stage,5);failure="export_failed";export_attempted=1;
    exported=a.construct(foreign,1,&exported_iface,1,NULL,surface,0u);if(!exported)goto done;
    if(a.listen(exported,(void (**)(void))&export_listener,&r)<0||a.roundtrip(d)<0)goto done;
    /* A second roundtrip gives an asynchronously assigned id a chance to arrive. */
    if(!r.export_event && a.roundtrip(d)<0)goto done;
    export_ok=r.export_event&&r.id[0]&&r.type==0;failure=export_ok?"none":"no_video_window_id";
    if(!export_ok || strchr(r.id,'?')){failure="invalid_window_id";goto done;}
    failure="region_failed";
    src=a.construct(comp,1,a.region,1,NULL);dst=a.construct(comp,1,a.region,1,NULL);
    if(!src||!dst)goto done;
    /* wl_region.add: x, y, width, height; own region only, 16:9. */
    a.marshal(src,1,0,0,media.width,media.height);a.marshal(dst,1,0,0,1920,1080);
    a.marshal(exported,1,src,dst);
    if(a.roundtrip(d)<0)goto done;
    region_ok=1;failure="none";
    atomic_store(&stage,8);feed_attempted=1;
    safe_cleanup=run_feed_source(r.id,native,sizeof native,source);source=NULL;
    /* Keep the export alive through Load, Feed, and Unload. If Unload was
       not confirmed, leave the connection intact until watchdog/process exit. */
done:
    container_close(source);
    atomic_store(&stage,6);
    if(d){protocol_error=a.get_error(d);if(safe_cleanup){if(src)a.destroy(src);if(dst)a.destroy(dst);if(exported)a.destroy(exported);if(surface)a.destroy(surface);if(foreign)a.destroy(foreign);if(comp)a.destroy(comp);if(reg)a.destroy(reg);a.disconnect(d);}}
    if(lib && safe_cleanup)dlclose(lib);
    atomic_store(&stage,7);
    snprintf(out,size,"{\"returnValue\":%s,\"waylandLibrary\":%s,\"symbolsAvailable\":%s,\"connected\":%s,\"registryRead\":%s,\"ownSurfaceCreated\":%s,\"exportAttempted\":%s,\"connectErrno\":%d,\"windowIdAssigned\":%s,\"windowId\":\"%s\",\"regionRequestCompleted\":%s,\"surfaceMapped\":false,\"feedAttempted\":%s,\"protocolError\":%d,\"surfaceFailure\":\"%s\",\"nativePlayback\":%s}",b(feed_attempted && strstr(native,"\"returnValue\":true")!=NULL),b(library),b(symbols),b(connected),b(registry_ok),b(surface_created),b(export_attempted),connection_error,b(export_ok),r.id,b(region_ok),b(feed_attempted),protocol_error,failure,native);
}
