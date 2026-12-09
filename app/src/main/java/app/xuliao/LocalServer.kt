package app.xuliao

import android.content.res.AssetManager
import java.io.BufferedInputStream
import java.io.BufferedOutputStream
import java.io.ByteArrayInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import javax.net.ssl.HttpsURLConnection

/**
 * 只监听 127.0.0.1 的极简 HTTP 服务：
 *   - 静态文件从 assets/www 里取
 *   - 以 /api/ 开头的请求原样转发到 DeepSeek，并把响应流式写回
 *
 * 为什么需要它：浏览器不允许网页直接请求 api.deepseek.com（没有 CORS 头）。
 * 页面从 http://127.0.0.1:PORT 加载，再请求同源的 /api/ 路径，就不存在跨域问题。
 */
class LocalServer(private val port: Int, private val assets: AssetManager) : Thread("xuliao-server") {

    companion object {
        private const val UPSTREAM = "https://api.deepseek.com"
    }

    @Volatile
    private var running = true

    private val serverSocket: ServerSocket =
        ServerSocket(port, 50, InetAddress.getByName("127.0.0.1"))

    val baseUrl: String get() = "http://127.0.0.1:${serverSocket.localPort}/"

    override fun run() {
        while (running) {
            val client: Socket
            try {
                client = serverSocket.accept()
            } catch (e: Exception) {
                if (!running) break
                continue
            }

            Thread {
                try {
                    handle(client)
                } catch (_: Throwable) {
                    // 单个请求出错不影响服务
                } finally {
                    try { client.close() } catch (_: Throwable) { }
                }
            }.start()
        }
    }

    fun shutdown() {
        running = false
        try { serverSocket.close() } catch (_: Throwable) { }
    }

    // ---------- 请求处理 ----------

    private fun handle(client: Socket) {
        val input = BufferedInputStream(client.getInputStream())
        val output = BufferedOutputStream(client.getOutputStream())

        val requestLine = readLine(input) ?: return
        val parts = requestLine.split(' ')
        val method = parts.getOrElse(0) { "GET" }
        val rawPath = parts.getOrElse(1) { "/" }

        val headers = LinkedHashMap<String, String>()
        while (true) {
            val line = readLine(input) ?: break
            if (line.isEmpty()) break
            val idx = line.indexOf(':')
            if (idx > 0) {
                headers[line.substring(0, idx).trim().lowercase()] = line.substring(idx + 1).trim()
            }
        }

        val contentLength = headers["content-length"]?.toIntOrNull() ?: 0
        val body = if (contentLength > 0) readExactly(input, contentLength) else ByteArray(0)

        val path = rawPath.substringBefore('?')
        val query = rawPath.substringAfter('?', "")

        if (path.startsWith("/api/")) {
            proxy(method, path, query, headers, body, output)
        } else {
            serveAsset(path, output)
        }
    }

    private fun readLine(input: InputStream): String? {
        val buffer = StringBuilder()
        while (true) {
            val b = input.read()
            if (b == -1) return if (buffer.isEmpty()) null else buffer.toString()
            if (b == '\n'.code) return buffer.toString().trimEnd('\r')
            buffer.append(b.toChar())
            if (buffer.length > 8192) return buffer.toString()
        }
    }

    private fun readExactly(input: InputStream, length: Int): ByteArray {
        val data = ByteArray(length)
        var offset = 0
        while (offset < length) {
            val read = input.read(data, offset, length - offset)
            if (read <= 0) break
            offset += read
        }
        return if (offset == length) data else data.copyOf(offset)
    }

    // ---------- 静态资源 ----------

    private fun serveAsset(path: String, out: OutputStream) {
        var name = if (path.isEmpty() || path == "/") "www/index.html" else "www$path"
        if (name.endsWith("/")) name += "index.html"

        val bytes = try {
            assets.open(name).use { it.readBytes() }
        } catch (e: Exception) {
            try {
                assets.open("www/index.html").use { it.readBytes() }
            } catch (e2: Exception) {
                null
            }
        }

        if (bytes == null) {
            writeSimple(out, 404, "text/plain; charset=utf-8", "not found".toByteArray())
            return
        }
        writeSimple(out, 200, mimeOf(name), bytes)
    }

    private fun mimeOf(name: String): String = when {
        name.endsWith(".html") -> "text/html; charset=utf-8"
        name.endsWith(".js") -> "application/javascript; charset=utf-8"
        name.endsWith(".css") -> "text/css; charset=utf-8"
        name.endsWith(".json") || name.endsWith(".webmanifest") -> "application/json; charset=utf-8"
        name.endsWith(".png") -> "image/png"
        name.endsWith(".svg") -> "image/svg+xml"
        else -> "application/octet-stream"
    }

    // ---------- 代理 ----------

    private fun proxy(
        method: String,
        path: String,
        query: String,
        headers: Map<String, String>,
        body: ByteArray,
        out: OutputStream
    ) {
        if (path == "/api/health") {
            health(out)
            return
        }

        val suffix = path.removePrefix("/api")
        val target = UPSTREAM + suffix + if (query.isNotEmpty()) "?$query" else ""

        try {
            val conn = URL(target).openConnection() as HttpsURLConnection
            conn.requestMethod = method
            conn.connectTimeout = 20000
            conn.readTimeout = 300000
            conn.setRequestProperty("Content-Type", headers["content-type"] ?: "application/json")
            conn.setRequestProperty("Accept", headers["accept"] ?: "*/*")
            headers["authorization"]?.let { conn.setRequestProperty("Authorization", it) }

            if (method != "GET" && method != "HEAD") {
                conn.doOutput = true
                conn.setFixedLengthStreamingMode(body.size)
                conn.outputStream.use { it.write(body) }
            }

            val code = conn.responseCode
            val mime = conn.contentType ?: "application/json"
            val stream = if (code in 200..299) {
                conn.inputStream
            } else {
                conn.errorStream ?: ByteArrayInputStream(ByteArray(0))
            }
            writeChunked(out, code, mime, stream)
        } catch (e: Exception) {
            val json = """{"error":{"message":"上游请求失败：${escape(e.javaClass.simpleName + ": " + (e.message ?: ""))}"}}"""
            writeSimple(out, 502, "application/json; charset=utf-8", json.toByteArray())
        }
    }

    /** 设置页的「测试」会打这个地址：探一次上游可达性 */
    private fun health(out: OutputStream) {
        val started = System.currentTimeMillis()
        val payload = """{"model":"deepseek-chat","messages":[{"role":"user","content":"ping"}],"stream":false}""".toByteArray()
        var status = -1
        var error = ""

        try {
            val conn = URL("$UPSTREAM/chat/completions").openConnection() as HttpsURLConnection
            conn.requestMethod = "POST"
            conn.connectTimeout = 10000
            conn.readTimeout = 20000
            conn.setRequestProperty("Content-Type", "application/json")
            conn.doOutput = true
            conn.outputStream.use { it.write(payload) }
            status = conn.responseCode
            try {
                (if (status in 200..299) conn.inputStream else conn.errorStream)?.close()
            } catch (_: Throwable) { }
        } catch (e: Exception) {
            error = e.javaClass.simpleName + ": " + (e.message ?: "")
        }

        val ms = System.currentTimeMillis() - started
        val json = if (status > 0) {
            """{"ok":true,"reachable":true,"upstream":"$UPSTREAM","upstream_status":$status,"body_bytes":${payload.size},"ms":$ms}"""
        } else {
            """{"ok":false,"reachable":false,"upstream":"$UPSTREAM","error":"${escape(error)}","body_bytes":${payload.size},"ms":$ms}"""
        }
        writeSimple(out, 200, "application/json; charset=utf-8", json.toByteArray())
    }

    // ---------- 响应写入 ----------

    private fun writeSimple(out: OutputStream, code: Int, mime: String, bytes: ByteArray) {
        val head = "HTTP/1.1 $code ${statusText(code)}\r\n" +
            "Content-Type: $mime\r\n" +
            "Content-Length: ${bytes.size}\r\n" +
            "Cache-Control: no-store\r\n" +
            "Connection: close\r\n\r\n"
        out.write(head.toByteArray())
        out.write(bytes)
        out.flush()
    }

    private fun writeChunked(out: OutputStream, code: Int, mime: String, input: InputStream) {
        val head = "HTTP/1.1 $code ${statusText(code)}\r\n" +
            "Content-Type: $mime\r\n" +
            "Cache-Control: no-cache\r\n" +
            "X-Accel-Buffering: no\r\n" +
            "Transfer-Encoding: chunked\r\n" +
            "Connection: close\r\n\r\n"
        out.write(head.toByteArray())

        val buffer = ByteArray(2048)
        try {
            input.use { stream ->
                while (true) {
                    val read = try { stream.read(buffer) } catch (e: Exception) { -1 }
                    if (read <= 0) break
                    out.write((Integer.toHexString(read) + "\r\n").toByteArray())
                    out.write(buffer, 0, read)
                    out.write("\r\n".toByteArray())
                    out.flush()
                }
            }
        } catch (_: Throwable) {
            // 客户端断开（切后台/取消）不算错误
        }

        try {
            out.write("0\r\n\r\n".toByteArray())
            out.flush()
        } catch (_: Throwable) { }
    }

    private fun statusText(code: Int): String = when (code) {
        200 -> "OK"
        201 -> "Created"
        204 -> "No Content"
        400 -> "Bad Request"
        401 -> "Unauthorized"
        402 -> "Payment Required"
        403 -> "Forbidden"
        404 -> "Not Found"
        408 -> "Request Timeout"
        413 -> "Payload Too Large"
        429 -> "Too Many Requests"
        500 -> "Internal Server Error"
        502 -> "Bad Gateway"
        503 -> "Service Unavailable"
        504 -> "Gateway Timeout"
        else -> "Status"
    }

    private fun escape(value: String): String =
        value.replace("\\", "\\\\").replace("\"", "'").replace("\n", " ").replace("\r", " ")
}
