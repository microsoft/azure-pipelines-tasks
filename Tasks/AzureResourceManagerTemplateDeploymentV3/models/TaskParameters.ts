import tl = require("azure-pipelines-task-lib/task");
import msRestAzure = require('azure-pipelines-tasks-azure-arm-rest/azure-arm-common');
import { AzureRMEndpoint } from 'azure-pipelines-tasks-azure-arm-rest/azure-arm-endpoint';
import { GraphManagementClient } from 'azure-pipelines-tasks-azure-arm-rest/azure-graph';
import { sanitizeForLoggingCommandIfEnabled } from '../operations/sanitize';

export class TaskParameters {

    public action: string;
    public resourceGroupName: string;
    public location: string;
    public csmFile: string;
    public csmParametersFile: string;
    public templateLocation: string;
    public csmFileLink: string;
    public csmParametersFileLink: string;
    public overrideParameters: string;
    public outputVariable: string;
    public subscriptionId: string;
    public endpointPortalUrl: string;
    public deploymentName: string;
    public deploymentMode: string;
    public credentials: msRestAzure.ApplicationTokenCredentials;
    public graphCredentials: msRestAzure.ApplicationTokenCredentials;
    public deploymentOutputs: string;
    public addSpnToEnvironment: boolean;
    public useWithoutJSON: boolean;
    public connectedService: string;
    public deploymentScope: string;
    public managementGroupId: string;
    public authScheme: string;
    
    private async getARMCredentials(connectedService: string): Promise<msRestAzure.ApplicationTokenCredentials> {
        var azureEndpoint = await new AzureRMEndpoint(connectedService).getEndpoint();
        return azureEndpoint.applicationTokenCredentials;
    }

    private async getGraphCredentials(connectedService: string): Promise<msRestAzure.ApplicationTokenCredentials> {
        var azureEndpoint = await new AzureRMEndpoint(connectedService).getEndpoint(true);
        return azureEndpoint.applicationTokenCredentials;
    }

    public async getTaskParameters() : Promise<TaskParameters>
    {
        try {

            //Deployment Scope
            this.deploymentScope = tl.getInput("deploymentScope");
            if(!this.deploymentScope){
                this.deploymentScope = "Resource Group";
            }

            var resourceGroupNameInServiceConnection;

            //Service Connection
            this.connectedService = tl.getInput("ConnectedServiceName", true);
            var endpointTelemetry = '{"endpointId":"' + this.connectedService + '"}';
            console.log("##vso[telemetry.publish area=TaskEndpointId;feature=AzureResourceManagerTemplateDeployment]" + endpointTelemetry);
            this.endpointPortalUrl = tl.getEndpointDataParameter(this.connectedService, "armManagementPortalUrl", true);
            var armServiceConnectionScope = tl.getEndpointDataParameter(this.connectedService, 'ScopeLevel', true);
            if(!!armServiceConnectionScope && armServiceConnectionScope === "Subscription"){
                var armServiceConnectionAuthScope = tl.getEndpointAuthorizationParameter(this.connectedService, 'scope', true);
                if(!!armServiceConnectionAuthScope){
                    var armServiceConnectionAuthScopeSplit = armServiceConnectionAuthScope.split("/");
                    if(!!armServiceConnectionAuthScopeSplit[4]){
                        armServiceConnectionScope = "Resource Group";
                        resourceGroupNameInServiceConnection = armServiceConnectionAuthScopeSplit[4];
                    }
                }
            }
            console.log(sanitizeForLoggingCommandIfEnabled(tl.loc("ARMServiceConnectionScope", armServiceConnectionScope)));

            //Management Group Id
            if(this.deploymentScope === "Management Group"){
                this.managementGroupId = tl.getEndpointDataParameter(this.connectedService, "ManagementGroupId", false);
            }

            //Subscripion Id
            this.subscriptionId = tl.getInput("subscriptionName");
            if(!this.subscriptionId && (this.deploymentScope === "Subscription" || this.deploymentScope === "Resource Group")) {
                this.subscriptionId = tl.getEndpointDataParameter(this.connectedService, "SubscriptionId", false);
            }

            //Resource group name
            this.resourceGroupName = tl.getInput("resourceGroupName");
            if(!this.resourceGroupName && this.deploymentScope === "Resource Group"){
                this.resourceGroupName = resourceGroupNameInServiceConnection;
                if(!this.resourceGroupName){
                    throw new Error(tl.loc("ResourceGroupNameNotProvided"));
                }
            }

            this.action = tl.getInput("action");

            //Location
            this.location = tl.getInput("location");
            if(!this.location && this.deploymentScope === "Resource Group" && this.action != "DeleteRG"){
                throw new Error(tl.loc("LocationNotProvided"));
            }

            //Deployment mode
            this.deploymentMode = tl.getInput("deploymentMode");
            if(!!this.deploymentMode && this.deploymentMode === "Complete" && this.deploymentScope != "Resource Group"){
                throw new Error(tl.loc("CompleteDeploymentModeNotSupported", this.deploymentScope));
            }

            this.templateLocation = tl.getInput("templateLocation");
            if (this.templateLocation === "Linked artifact") {
                this.csmFile = tl.getPathInput("csmFile");
                this.csmParametersFile = tl.getPathInput("csmParametersFile");
            } else {
                this.csmFileLink = tl.getInput("csmFileLink");
                this.csmParametersFileLink = tl.getInput("csmParametersFileLink");
            }
            this.overrideParameters = tl.getInput("overrideParameters");
            this.outputVariable = tl.getInput("outputVariable");
            this.deploymentName = tl.getInput("deploymentName");
            this.credentials = await this.getARMCredentials(this.connectedService);
            this.authScheme = tl.getEndpointAuthorizationScheme(this.connectedService, true);
            this.graphCredentials = await this.getGraphCredentials(this.connectedService);
            this.deploymentOutputs = tl.getInput("deploymentOutputs");
            this.addSpnToEnvironment = tl.getBoolInput("addSpnToEnvironment", false);
            this.useWithoutJSON = tl.getBoolInput("useWithoutJSON", false);

            return this;
        } catch (error) {
            throw new Error(tl.loc("ARGD_ConstructorFailed", error.message));
        }
    }
}
