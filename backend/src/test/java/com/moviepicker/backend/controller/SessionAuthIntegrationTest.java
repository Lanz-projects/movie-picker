package com.moviepicker.backend.controller;

import com.jayway.jsonpath.JsonPath;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.web.servlet.MockMvc;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
@ActiveProfiles("test")
class SessionAuthIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Test
    void missingAndWrongHostTokensCannotChangeSessionStatus() throws Exception {
        String createResponse = mockMvc.perform(post("/api/sessions")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("""
                                {"hostName":"Auth integration host","maxUsers":5,"maxSuggestionsPerUser":3}
                                """))
                .andExpect(status().isCreated())
                .andReturn().getResponse().getContentAsString();
        String roomCode = JsonPath.read(createResponse, "$.roomCode");

        String updateRequest = """
                {"status":"VOTING"}
                """;
        mockMvc.perform(patch("/api/sessions/{roomCode}/status", roomCode)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(updateRequest))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(patch("/api/sessions/{roomCode}/status", roomCode)
                        .header("X-Session-Token", "not-a-valid-token")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(updateRequest))
                .andExpect(status().isUnauthorized());

        mockMvc.perform(get("/api/sessions/{roomCode}", roomCode))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("WAITING"));
    }
}
