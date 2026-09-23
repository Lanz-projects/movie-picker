package com.moviepicker.backend.config;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.Collections;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.messaging.converter.StringMessageConverter;
import org.springframework.messaging.simp.stomp.StompSession;
import org.springframework.messaging.simp.stomp.StompSessionHandlerAdapter;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.web.socket.WebSocketHttpHeaders;
import org.springframework.web.socket.client.standard.StandardWebSocketClient;
import org.springframework.web.socket.messaging.WebSocketStompClient;
import org.springframework.web.socket.sockjs.client.SockJsClient;
import org.springframework.web.socket.sockjs.client.Transport;
import org.springframework.web.socket.sockjs.client.WebSocketTransport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = "app.allowed-origins=http://localhost:3000,http://127.0.0.1:3000,https://frontend.example.test")
@ActiveProfiles("test")
public class WebSocketConfigTest {

    @LocalServerPort
    private int port;

    private WebSocketStompClient nativeStompClient;
    private WebSocketStompClient sockJsStompClient;

    @BeforeEach
    public void setUp() {
        nativeStompClient = new WebSocketStompClient(new StandardWebSocketClient());
        nativeStompClient.setMessageConverter(new StringMessageConverter());

        List<Transport> transports = Collections.singletonList(new WebSocketTransport(new StandardWebSocketClient()));
        sockJsStompClient = new WebSocketStompClient(new SockJsClient(transports));
        sockJsStompClient.setMessageConverter(new StringMessageConverter());
    }

    @AfterEach
    public void tearDown() {
        if (nativeStompClient != null && nativeStompClient.isRunning()) {
            nativeStompClient.stop();
        }
        if (sockJsStompClient != null && sockJsStompClient.isRunning()) {
            sockJsStompClient.stop();
        }
    }

    @Test
    public void testNativeWebSocketConnection_Success() throws Exception {
        String url = String.format("ws://localhost:%d/ws", port);

        StompSession session = connectNative(url, "https://frontend.example.test")
                .get(5, TimeUnit.SECONDS);

        assertThat(session).isNotNull();
        assertThat(session.isConnected()).isTrue();
        session.disconnect();
    }

    @Test
    public void testNativeWebSocketConnection_RejectsUnlistedOrigin() {
        String url = String.format("ws://localhost:%d/ws", port);

        assertThatThrownBy(() -> connectNative(url, "https://unlisted.example.test")
                .get(5, TimeUnit.SECONDS)).isInstanceOf(ExecutionException.class);
    }

    @Test
    public void testSockJsConnection_Success() throws Exception {
        String url = String.format("http://localhost:%d/ws", port);

        CompletableFuture<StompSession> sessionFuture = sockJsStompClient.connectAsync(
                url, headers("https://frontend.example.test"), new StompSessionHandlerAdapter() {});

        StompSession session = sessionFuture.get(5, TimeUnit.SECONDS);

        assertThat(session).isNotNull();
        assertThat(session.isConnected()).isTrue();
        session.disconnect();
    }

    @Test
    public void testSockJsHandshake_RejectsUnlistedOrigin() throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(
                        String.format("http://localhost:%d/ws/info", port)))
                .header("Origin", "https://unlisted.example.test")
                .GET().build();

        HttpResponse<Void> response = HttpClient.newHttpClient().send(request,
                HttpResponse.BodyHandlers.discarding());

        assertThat(response.statusCode()).isEqualTo(403);
    }

    @Test
    public void testRestPreflight_AllowsConfiguredOriginAndRejectsUnlistedOrigin() throws Exception {
        assertPreflightOrigin("https://frontend.example.test", true);
        assertPreflightOrigin("https://unlisted.example.test", false);
    }

    private CompletableFuture<StompSession> connectNative(String url, String origin) {
        return nativeStompClient.connectAsync(url, headers(origin), new StompSessionHandlerAdapter() {});
    }

    private WebSocketHttpHeaders headers(String origin) {
        WebSocketHttpHeaders headers = new WebSocketHttpHeaders();
        headers.setOrigin(origin);
        return headers;
    }

    private void assertPreflightOrigin(String origin, boolean allowed) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(
                        String.format("http://localhost:%d/api/v1/sessions/TEST", port)))
                .header("Origin", origin)
                .header("Access-Control-Request-Method", "GET")
                .method("OPTIONS", HttpRequest.BodyPublishers.noBody()).build();
        HttpResponse<Void> response = HttpClient.newHttpClient().send(request,
                HttpResponse.BodyHandlers.discarding());

        assertThat(response.statusCode()).isEqualTo(allowed ? 200 : 403);
        assertThat(response.headers().firstValue("Access-Control-Allow-Origin").orElse(null))
                .isEqualTo(allowed ? origin : null);
    }
}
