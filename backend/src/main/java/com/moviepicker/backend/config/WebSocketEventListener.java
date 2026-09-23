package com.moviepicker.backend.config;

import java.time.Instant;
import java.util.Map;

import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.context.event.EventListener;
import org.springframework.messaging.simp.stomp.StompHeaderAccessor;
import org.springframework.scheduling.TaskScheduler;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.messaging.SessionDisconnectEvent;

import com.moviepicker.backend.dto.LeaveSessionRequest;
import com.moviepicker.backend.exception.ResourceNotFoundException;
import com.moviepicker.backend.service.SessionService;
import com.moviepicker.backend.service.WebSocketPresenceService;

import lombok.extern.slf4j.Slf4j;

@Slf4j
@Component
public class WebSocketEventListener {

    private final SessionService sessionService;
    private final WebSocketPresenceService presenceService;
    private final TaskScheduler taskScheduler;

    private static final long RECONNECT_GRACE_PERIOD_SECONDS = 5;
    private static final String DISCONNECT_HANDLED_ATTRIBUTE = "presenceDisconnectHandled";

    public WebSocketEventListener(
            SessionService sessionService,
            WebSocketPresenceService presenceService,
            @Qualifier("taskScheduler") TaskScheduler taskScheduler) {
        this.sessionService = sessionService;
        this.presenceService = presenceService;
        this.taskScheduler = taskScheduler;
    }

    @EventListener
    public void handleSessionDisconnect(SessionDisconnectEvent event) {
        StompHeaderAccessor headerAccessor = StompHeaderAccessor.wrap(event.getMessage());
        Map<String, Object> sessionAttributes = headerAccessor.getSessionAttributes();

        if (sessionAttributes == null) {
            return;
        }

        String roomCode;
        Long userId;
        String displayName;
        synchronized (sessionAttributes) {
            if (Boolean.TRUE.equals(sessionAttributes.get(DISCONNECT_HANDLED_ATTRIBUTE))) {
                return;
            }
            sessionAttributes.put(DISCONNECT_HANDLED_ATTRIBUTE, Boolean.TRUE);
            roomCode = (String) sessionAttributes.get("roomCode");
            userId = (Long) sessionAttributes.get("userId");
            displayName = (String) sessionAttributes.get("displayName");
        }

        if (roomCode != null && userId != null) {
            presenceService.userDisconnected(roomCode, userId);

            log.info("WebSocket disconnected for user '{}' (id={}) in room '{}'. Starting {}s reconnect grace period...",
                    displayName, userId, roomCode, RECONNECT_GRACE_PERIOD_SECONDS);

            taskScheduler.schedule(() -> {
                try {
                    if (!presenceService.isUserConnected(roomCode, userId)) {
                        log.info("User '{}' (id={}) did not reconnect within grace period. Removing from room '{}'...",
                                displayName, userId, roomCode);
                        sessionService.leaveSessionByRoomCode(
                                roomCode,
                                LeaveSessionRequest.builder().userId(userId).build()
                        );
                    } else {
                        log.info("User '{}' (id={}) reconnected to room '{}' successfully. Session preserved.",
                                displayName, userId, roomCode);
                    }
                } catch (ResourceNotFoundException e) {
                    log.debug("Session or user already removed: {}", e.getMessage());
                } catch (Exception e) {
                    log.error("Failed to clean up departed user id={} in room={} after reconnect grace period",
                            userId, roomCode, e);
                }
            }, Instant.now().plusSeconds(RECONNECT_GRACE_PERIOD_SECONDS));
        }
    }
}
