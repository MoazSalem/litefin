// SPDX-License-Identifier: GPL-3.0-or-later
#include "curl_api.hpp"

#include <dlfcn.h>
#include <link.h>
#include <pthread.h>

#include <cstring>
#include <type_traits>
#include <vector>

namespace wnk::net {

namespace {

// libcurl's SONAME by firmware [VM: Beanjar 1.4.0, 2.2.3, 3.4.3, 3.9.3 and 4.4.3, 2026-12-11]:
// libcurl.so.4 from webOS 5; before, only libcurl.so.5 (curl 7.29 to 7.53, the same API). The others
// are what Debian-style and GnuTLS builds call it. Tried in order; the first that loads is used.
constexpr const char *kCurlNames[] = {"libcurl.so.4", "libcurl.so.5", "libcurl-gnutls.so.4", "libcurl.so"};

// OpenSSL before 1.1 is thread-safe only once the program installs locking callbacks; libcurl does
// not. Firmware before webOS 6 ships OpenSSL 1.0 (1.0.1h to 1.0.2p on the VMs above and on 5.6.2),
// and the kit's HTTP client runs requests on several workers. Finds the libcrypto the TV's curl
// loaded and, if it has the 1.0 callback API (1.1 made those functions macros, so the symbols are
// absent), installs pthread locks.
std::vector<pthread_mutex_t> *g_ssl_locks = nullptr;
void ssl_locking(int mode, int n, const char *, int) {
    if (g_ssl_locks == nullptr || n < 0 || static_cast<size_t>(n) >= g_ssl_locks->size()) return;
    if ((mode & 1) != 0) pthread_mutex_lock(&(*g_ssl_locks)[static_cast<size_t>(n)]);  // CRYPTO_LOCK
    else pthread_mutex_unlock(&(*g_ssl_locks)[static_cast<size_t>(n)]);
}
unsigned long ssl_thread_id() { return static_cast<unsigned long>(pthread_self()); }

bool install_ssl_locks() {
    std::string path;
    dl_iterate_phdr(
        [](dl_phdr_info *info, size_t, void *out) {
            if (info->dlpi_name == nullptr || std::strstr(info->dlpi_name, "libcrypto.so") == nullptr) return 0;
            *static_cast<std::string *>(out) = info->dlpi_name;
            return 1;
        },
        &path);
    if (path.empty()) return false;
    void *h = dlopen(path.c_str(), RTLD_NOW | RTLD_NOLOAD);
    if (h == nullptr) return false;
    auto num_locks = reinterpret_cast<int (*)()>(dlsym(h, "CRYPTO_num_locks"));
    auto set_locking = reinterpret_cast<void (*)(void (*)(int, int, const char *, int))>(dlsym(h, "CRYPTO_set_locking_callback"));
    auto get_locking = reinterpret_cast<void *(*)()>(dlsym(h, "CRYPTO_get_locking_callback"));
    auto set_id = reinterpret_cast<void (*)(unsigned long (*)())>(dlsym(h, "CRYPTO_set_id_callback"));
    if (num_locks == nullptr || set_locking == nullptr) return false;  // OpenSSL 1.1 or later
    if (get_locking != nullptr && get_locking() != nullptr) return false;  // someone installed theirs
    g_ssl_locks = new std::vector<pthread_mutex_t>(static_cast<size_t>(num_locks()));
    for (auto &m : *g_ssl_locks) pthread_mutex_init(&m, nullptr);
    if (set_id != nullptr) set_id(&ssl_thread_id);
    set_locking(&ssl_locking);
    return true;
}

}  // namespace

const CurlApi &api() {
    static CurlApi a = [] {
        CurlApi c;
        void *lib = nullptr;
        const char *soname = nullptr;
        for (const char *name : kCurlNames) {
            if ((lib = dlopen(name, RTLD_NOW | RTLD_LOCAL)) != nullptr) {
                soname = name;
                break;
            }
        }
        if (lib == nullptr) {
            const char *e = dlerror();
            c.error = e != nullptr ? e : "no libcurl (libcurl.so.4, .so.5) could be loaded";
            return c;
        }
        bool ok = true;
        auto sym = [&](auto &fn, const char *name) {
            fn = reinterpret_cast<std::remove_reference_t<decltype(fn)>>(dlsym(lib, name));
            if (fn == nullptr) {
                ok = false;
                c.error += std::string(c.error.empty() ? std::string(soname) + " lacks " : ", ") + name;
            }
        };
        sym(c.global_init, "curl_global_init");
        sym(c.easy_init, "curl_easy_init");
        sym(c.easy_setopt, "curl_easy_setopt");
        sym(c.easy_getinfo, "curl_easy_getinfo");
        sym(c.easy_cleanup, "curl_easy_cleanup");
        sym(c.easy_strerror, "curl_easy_strerror");
        sym(c.slist_append, "curl_slist_append");
        sym(c.slist_free_all, "curl_slist_free_all");
        sym(c.multi_init, "curl_multi_init");
        sym(c.multi_add_handle, "curl_multi_add_handle");
        sym(c.multi_remove_handle, "curl_multi_remove_handle");
        sym(c.multi_perform, "curl_multi_perform");
        sym(c.multi_wait, "curl_multi_wait");
        sym(c.multi_info_read, "curl_multi_info_read");
        sym(c.multi_cleanup, "curl_multi_cleanup");
        sym(c.version_info, "curl_version_info");
        sym(c.easy_perform, "curl_easy_perform");
        sym(c.easy_send, "curl_easy_send");
        sym(c.easy_recv, "curl_easy_recv");
        c.share_init = reinterpret_cast<decltype(c.share_init)>(dlsym(lib, "curl_share_init"));
        c.share_setopt = reinterpret_cast<decltype(c.share_setopt)>(dlsym(lib, "curl_share_setopt"));
        c.share_cleanup = reinterpret_cast<decltype(c.share_cleanup)>(dlsym(lib, "curl_share_cleanup"));
        if (!ok) {
            c.easy_init = nullptr;
            return c;
        }
        // curl_global_init is not thread-safe; done once here, before any worker uses curl.
        if (c.global_init(CURL_GLOBAL_DEFAULT) != CURLE_OK) {
            c.error = "curl_global_init failed";
            c.easy_init = nullptr;
            return c;
        }
        if (const curl_version_info_data *v = c.version_info(CURLVERSION_NOW)) {
            c.version = std::string("libcurl/") + (v->version ? v->version : "?");
            if (v->ssl_version != nullptr) c.version += std::string(" ") + v->ssl_version;
        }
        if (std::strcmp(soname, kCurlNames[0]) != 0) c.version += std::string(" (") + soname + ")";
        if (install_ssl_locks()) c.version += " +1.0 locks";
        return c;
    }();
    return a;
}


}  // namespace wnk::net
