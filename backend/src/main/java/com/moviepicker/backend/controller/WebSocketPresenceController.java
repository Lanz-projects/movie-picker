package com.moviepicker.backend.controller;

import com.moviepicker.backend.dto.UserPresenceDto;
import com.moviepicker.backend.exception.ForbiddenException;
import com.moviepicker.backend.model.User;
import com.moviepicker.backend.security.auth.SessionSecurityService;
import com.moviepicker.backend.service.WebSocketPresenceService;
import jakarta.validation.Valid;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.messaging.handler.annotation.MessageMapping;
import org.springframework.messaging.handler.annotation.Payload;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.stereotype.Controller;

import java.util.Map;

@Slf4j
@Controller
@RequiredArgsConstructor
public class WebSocketPresenceController {

    private static final String PRESENCE_REGISTERED_ATTRIBUTE = "presenceRegistered";
    private static final String DISCONNECT_HANDLED_ATTRIBUTE = "presenceDisconnectHandled";

    private final WebSocketPresenceService presenceService;
    private final SessionSecurityService sessionSecurityService;

    @MessageMapping("/room/register")
    public void registerPresence(@Valid @Payload UserPresenceDto presence, SimpMessageHeaderAccessor headerAccessor) {
        User user = sessionSecurityService.validateUserToken(
                presence.getRoomCode(), presence.getUserId(), headerAccessor.getFirstNativeHeader("X-Session-Token"));
        String roomCode = user.getSession().getRoomCode().trim();
        String displayName = user.getDisplayName().trim();
        Map<String, Object> sessionAttributes = headerAccessor.getSessionAttributes();
        if (sessionAttributes != null) {
            // A client may register again after reconnecting its subscriptions on the same
            // STOMP connection. Count that connection only once so its eventual disconnect
            // can correctly release the presence count.
            synchronized (sessionAttributes) {
                if (Boolean.TRUE.equals(sessionAttributes.get(DISCONNECT_HANDLED_ATTRIBUTE))) {
                    return;
                }
                if (Boolean.TRUE.equals(sessionAttributes.get(PRESENCE_REGISTERED_ATTRIBUTE))) {
                    if (!roomCode.equals(sessionAttributes.get("roomCode"))
                            || !user.getId().equals(sessionAttributes.get("userId"))) {
                        throw new ForbiddenException("A WebSocket connection cannot register as a different room member");
                    }
                    return;
                }

                sessionAttributes.put("roomCode", roomCode);
                sessionAttributes.put("userId", user.getId());
                sessionAttributes.put("displayName", displayName);
                sessionAttributes.put(PRESENCE_REGISTERED_ATTRIBUTE, Boolean.TRUE);
                presenceService.userConnected(roomCode, user.getId());
            }

            log.info("Registered WebSocket presence: user '{}' (id={}) in room '{}' (sessionId={})",
                    displayName, user.getId(), roomCode, headerAccessor.getSessionId());
        }
    }
}
