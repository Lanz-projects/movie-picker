package com.moviepicker.backend.config;

import java.util.List;

import org.springframework.beans.factory.config.BeanFactoryPostProcessor;
import org.springframework.beans.factory.config.ConfigurableListableBeanFactory;
import org.springframework.context.EnvironmentAware;
import org.springframework.context.annotation.Profile;
import org.springframework.core.env.Environment;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

@Component
@Profile("prod")
public class ProductionDatabaseEnvironmentValidator implements BeanFactoryPostProcessor, EnvironmentAware {

    private static final List<String> REQUIRED_VARIABLES = List.of("DB_URL", "DB_USER", "DB_PASSWORD");

    private Environment environment;

    @Override
    public void setEnvironment(Environment environment) {
        this.environment = environment;
    }

    @Override
    public void postProcessBeanFactory(ConfigurableListableBeanFactory beanFactory) {
        List<String> missing = REQUIRED_VARIABLES.stream()
                .filter(name -> !StringUtils.hasText(environment.getProperty(name)))
                .toList();

        if (!missing.isEmpty()) {
            throw new IllegalStateException("Required production database environment variables are missing or blank: "
                    + String.join(", ", missing));
        }
    }
}
