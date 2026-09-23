package com.moviepicker.backend.controller;

import com.moviepicker.backend.dto.UserPresenceDto;
import com.moviepicker.backend.exception.UnauthorizedException;
import com.moviepicker.backend.exception.ForbiddenException;
import com.moviepicker.backend.model.Session;
import com.moviepicker.backend.model.User;
import com.moviepicker.backend.security.auth.SessionSecurityService;
import com.moviepicker.backend.service.WebSocketPresenceService;
import org.junit.jupiter.api.Test;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;

import java.util.HashMap;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.*;

class WebSocketPresenceControllerTest {
    private final WebSocketPresenceService presenceService = mock(WebSocketPresenceService.class);
    private final SessionSecurityService securityService = mock(SessionSecurityService.class);
    private final WebSocketPresenceController controller = new WebSocketPresenceController(presenceService, securityService);

    @Test
    void registersValidatedIdentityAndDisplayName() {
        UserPresenceDto payload = UserPresenceDto.builder().roomCode("ROOM").userId(4L)
                .displayName("Impersonated").build();
        User authenticatedUser = User.builder().id(4L).displayName("Alice")
                .session(Session.builder().roomCode("ROOM").build()).build();
        when(securityService.validateUserToken("ROOM", 4L, "valid-token")).thenReturn(authenticatedUser);
        SimpMessageHeaderAccessor headers = headerAccessor(new HashMap<>(), "valid-token");

        controller.registerPresence(payload, headers);

        verify(presenceService).userConnected("ROOM", 4L);
        org.junit.jupiter.api.Assertions.assertEquals("Alice", headers.getSessionAttributes().get("displayName"));
    }

    @Test
    void rejectsMissingTokenWithoutRegisteringPresence() {
        UserPresenceDto payload = UserPresenceDto.builder().roomCode("ROOM").userId(4L)
                .displayName("Alice").build();
        when(securityService.validateUserToken("ROOM", 4L, null))
                .thenThrow(new UnauthorizedException("Missing token"));

        assertThrows(UnauthorizedException.class,
                () -> controller.registerPresence(payload, headerAccessor(new HashMap<>(), null)));
        verifyNoInteractions(presenceService);
    }

    @Test
    void repeatedRegistrationOnSameSocketCountsPresenceOnlyOnce() {
        UserPresenceDto payload = UserPresenceDto.builder().roomCode("ROOM").userId(4L)
                .displayName("Alice").build();
        User authenticatedUser = User.builder().id(4L).displayName("Alice")
                .session(Session.builder().roomCode("ROOM").build()).build();
        when(securityService.validateUserToken("ROOM", 4L, "valid-token")).thenReturn(authenticatedUser);
        Map<String, Object> attributes = new HashMap<>();
        SimpMessageHeaderAccessor headers = headerAccessor(attributes, "valid-token");

        controller.registerPresence(payload, headers);
        controller.registerPresence(payload, headers);

        verify(presenceService, times(1)).userConnected("ROOM", 4L);
    }

    @Test
    void rejectsIdentitySwitchOnSameSocket() {
        UserPresenceDto alicePayload = UserPresenceDto.builder().roomCode("ROOM").userId(4L)
                .displayName("Alice").build();
        UserPresenceDto bobPayload = UserPresenceDto.builder().roomCode("ROOM").userId(5L)
                .displayName("Bob").build();
        User alice = User.builder().id(4L).displayName("Alice")
                .session(Session.builder().roomCode("ROOM").build()).build();
        User bob = User.builder().id(5L).displayName("Bob")
                .session(Session.builder().roomCode("ROOM").build()).build();
        when(securityService.validateUserToken("ROOM", 4L, "alice-token")).thenReturn(alice);
        when(securityService.validateUserToken("ROOM", 5L, "bob-token")).thenReturn(bob);
        SimpMessageHeaderAccessor headers = headerAccessor(new HashMap<>(), "alice-token");

        controller.registerPresence(alicePayload, headers);
        headers.setNativeHeader("X-Session-Token", "bob-token");

        assertThrows(ForbiddenException.class, () -> controller.registerPresence(bobPayload, headers));
        verify(presenceService, times(1)).userConnected("ROOM", 4L);
        verify(presenceService, never()).userConnected("ROOM", 5L);
    }

    private SimpMessageHeaderAccessor headerAccessor(Map<String, Object> attributes, String token) {
        SimpMessageHeaderAccessor accessor = SimpMessageHeaderAccessor.create(SimpMessageType.MESSAGE);
        accessor.setSessionAttributes(attributes);
        if (token != null) accessor.setNativeHeader("X-Session-Token", token);
        return accessor;
    }
}
