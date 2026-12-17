/* SPDX-License-Identifier: GPL-3.0-or-later */
#include "http_reader_bridge.h"
#include <algorithm>
#include <cassert>
#include <cstdlib>
#include <cstdio>
#include <string>
#include <vector>
int main(){
    const char *base=std::getenv("WNK_TEST_HTTP_BASE");assert(base);
    const bool security = std::getenv("STARFISH_TEST_HEADERS") != nullptr;
    std::string url=std::string(base)+(security?"/secure-range":"/range?n=24000000&drop=4194304");
    HttpReader *r=nullptr;assert(http_reader_open(url.c_str(),"fixture-token+1",&r)==1);
    assert(http_reader_seekable(r)&&http_reader_size(r)==24000000);
    auto verify=[&](int64_t offset,int size){
        std::vector<unsigned char> buf(32768);
        while(size>0){
            int n=(int)http_reader_read(r,buf.data(),(size_t)std::min(size,(int)buf.size()));
            assert(n>0);for(int i=0;i<n;i++)assert(buf[i]==(offset+i)%251);
            size-=n;offset+=n;
        }
        assert(http_reader_position(r)==offset);
    };
    verify(0,5000000);
    assert(http_reader_seek(r,4800000));verify(4800000,10000);
    assert(http_reader_seek(r,19000000));verify(19000000,1000000);
    http_reader_interrupt(r,1);unsigned char n;assert(http_reader_read(r,&n,1)==-1&&http_reader_interrupted(r));
    http_reader_interrupt(r,0);assert(http_reader_seek(r,23999000));verify(23999000,1000);
    assert(http_reader_read(r,&n,1)==0);http_reader_close(r);
    puts("OK: actual Phase3D libcurl ring via C bridge, Range retry, back/forward seek, interrupt, EOF");
    if(security){
        r=nullptr;
        auto redirect=std::string(base)+"/redirect";
        assert(http_reader_open(redirect.c_str(),"fixture-token+1",&r)==-1 && r==nullptr);
        assert(http_reader_open(url.c_str(),"wrong-token",&r)==-1 && r==nullptr);
        assert(http_reader_open(url.c_str(),"x\r\nInjected: yes",&r)==-1 && r==nullptr);
        assert(http_reader_open(url.c_str(),"",&r)==-1 && r==nullptr);
        puts("OK: redirect blocked, bad/missing credential rejected");
    }
}
