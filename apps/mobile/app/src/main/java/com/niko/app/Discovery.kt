package com.niko.app

import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.InetAddress
import java.net.SocketTimeoutException

/** Finds NIKO servers on the local Wi-Fi using the same UDP discovery beacon as the desktop app. */
object Discovery {
    data class Found(val url: String, val name: String, val model: String)

    fun discover(timeoutMs: Long = 2000): List<Found> {
        val results = LinkedHashMap<String, Found>()
        val socket = try {
            DatagramSocket().apply {
                broadcast = true
                soTimeout = 300
            }
        } catch (_: Exception) {
            return emptyList()
        }
        try {
            val payload = "NIKO_DISCOVER_V1".toByteArray(Charsets.UTF_8)
            for (target in listOf("255.255.255.255", "127.0.0.1")) {
                try {
                    socket.send(DatagramPacket(payload, payload.size, InetAddress.getByName(target), 8788))
                } catch (_: Exception) {
                }
            }
            val deadline = System.currentTimeMillis() + timeoutMs
            val buffer = ByteArray(2048)
            while (System.currentTimeMillis() < deadline) {
                val packet = DatagramPacket(buffer, buffer.size)
                try {
                    socket.receive(packet)
                } catch (_: SocketTimeoutException) {
                    continue
                } catch (_: Exception) {
                    break
                }
                try {
                    val obj = JSONObject(String(packet.data, 0, packet.length, Charsets.UTF_8))
                    if (!obj.optBoolean("niko", false)) continue
                    val host = packet.address?.hostAddress ?: continue
                    val port = obj.optInt("httpPort", obj.optInt("port", 8787))
                    val url = "http://$host:$port"
                    results[url] = Found(url, obj.optString("name", "NIKO"), obj.optString("model", ""))
                } catch (_: Exception) {
                }
            }
        } finally {
            socket.close()
        }
        return results.values.toList()
    }
}
