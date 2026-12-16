/* SPDX-License-Identifier: GPL-3.0-or-later */
/* Glue only: network ring, condition variables, Range reconnects and libcurl
 * transport are the actual unmodified standalone Phase3D implementations. */
#include "http_reader_bridge.h"
#include "wnk/net/http_stream.hpp"
#include <memory>
using wnk::net::HttpStream;
using wnk::net::HttpStreamOptions;
using wnk::net::HttpTransport;
using wnk::net::NetError;
struct HttpReader { std::unique_ptr<HttpStream> stream; };
extern "C" int http_reader_open(const char *url,HttpReader **out){
    *out=nullptr;
    try {
        auto transport=wnk::net::make_curl_transport();
        if(!transport)return 0;
        HttpStreamOptions options;
        // The existing service accepts private HTTP IPv4 only. Do not let
        // redirects bypass that restriction; proxies are disabled by transport.
        options.max_redirects=0;
        auto r=std::make_unique<HttpReader>();
        r->stream=std::make_unique<HttpStream>(std::shared_ptr<HttpTransport>(std::move(transport)),url,options);
        if(!r->stream->open())return -1;
        *out=r.release();return 1;
    }catch(...){return -1;}
}
extern "C" int64_t http_reader_read(HttpReader *r,void *p,size_t n){try{return r->stream->read(p,n);}catch(...){return -1;}}
extern "C" int http_reader_seek(HttpReader *r,int64_t p){try{return r->stream->seek(p);}catch(...){return 0;}}
extern "C" int64_t http_reader_size(HttpReader *r){return r->stream->size();}
extern "C" int64_t http_reader_position(HttpReader *r){return r->stream->position();}
extern "C" int http_reader_seekable(HttpReader *r){return r->stream->seekable();}
extern "C" int http_reader_interrupted(HttpReader *r){return r->stream->error()==NetError::Cancelled;}
extern "C" void http_reader_interrupt(HttpReader *r,int on){if(r){if(on)r->stream->interrupt();else r->stream->reset_interrupt();}}
extern "C" void http_reader_close(HttpReader *r){delete r;}
