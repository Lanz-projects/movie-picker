package com.moviepicker.backend.controller;

import com.moviepicker.backend.dto.UserPresenceDto;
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
            sessionAttributes.put("roomCode", roomCode);
            sessionAttributes.put("userId", user.getId());
            sessionAttributes.put("displayName", displayName);

            log.info("Registered WebSocket presence: user '{}' (id={}) in room '{}' (sessionId={})",
                    displayName, user.getId(), roomCode, headerAccessor.getSessionId());
        }
        presenceService.userConnected(roomCode, user.getId());
    }
}
