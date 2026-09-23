package com.moviepicker.backend.controller;

import com.moviepicker.backend.dto.VoteMessageDto;
import com.moviepicker.backend.exception.UnauthorizedException;
import com.moviepicker.backend.model.VoteType;
import com.moviepicker.backend.security.auth.SessionSecurityService;
import com.moviepicker.backend.service.VoteService;
import org.junit.jupiter.api.Test;
import org.springframework.messaging.simp.SimpMessageHeaderAccessor;
import org.springframework.messaging.simp.SimpMessageType;

import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.mockito.Mockito.*;

class VoteMessageControllerTest {
    private final VoteService voteService = mock(VoteService.class);
    private final SessionSecurityService securityService = mock(SessionSecurityService.class);
    private final VoteMessageController controller = new VoteMessageController(voteService, securityService);

    @Test
    void validatesTokenBeforeCastingVote() {
        VoteMessageDto message = VoteMessageDto.builder().roomCode("ROOM").userId(4L)
                .movieSuggestionId(9L).voteType(VoteType.YES).build();
        SimpMessageHeaderAccessor headers = SimpMessageHeaderAccessor.create(SimpMessageType.MESSAGE);
        headers.setNativeHeader("X-Session-Token", "valid-token");

        controller.handleVote(message, headers);

        verify(securityService).validateUserToken("ROOM", 4L, "valid-token");
        verify(voteService).castVoteAndBroadcastByRoomCode(eq("ROOM"), any());
    }

    @Test
    void rejectsInvalidTokenWithoutCastingVote() {
        VoteMessageDto message = VoteMessageDto.builder().roomCode("ROOM").userId(4L)
                .movieSuggestionId(9L).voteType(VoteType.YES).build();
        SimpMessageHeaderAccessor headers = SimpMessageHeaderAccessor.create(SimpMessageType.MESSAGE);
        when(securityService.validateUserToken("ROOM", 4L, null))
                .thenThrow(new UnauthorizedException("Missing token"));

        assertThrows(UnauthorizedException.class, () -> controller.handleVote(message, headers));
        verifyNoInteractions(voteService);
    }
}
